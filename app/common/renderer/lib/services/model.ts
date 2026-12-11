import {SAUCE_DATA_CENTERS, SERVER_TYPES} from '../../constants/session-builder.js';
import type {ServerType} from '../../constants/session-builder.js';
import {DEFAULT_SERVER_PROPS} from '../../constants/webdriver.js';
import type {SessionServer} from '../../types/session.js';
import {getRandomId} from '../../utils/other.js';
import type {Service, ServiceDevice, ServiceEndpoint, ServiceSource} from './types.js';
type CreateServiceOptions = ServiceEndpoint & {name?: string; source?: ServiceSource};

export function isAppiumServer(serverType: ServerType): boolean {
  return serverType === SERVER_TYPES.REMOTE || serverType === SERVER_TYPES.LOCAL;
}

export function isLoopback(host: string): boolean {
  return /^(localhost\.?|127\.0\.0\.1|::1|\[::1\])$/i.test(host);
}

export function endpointUrl(host: string, port: string | number, path: string, https?: boolean): URL {
  const hostname = host.trim().toLowerCase();
  // URL otherwise accepts some invalid host strings as credentials, a path or a different port.
  if (!hostname || /[\s/@\\?#%]/.test(hostname) || !/^\d+$/.test(String(port)) || +port < 1 || +port > 65535) {
    throw new Error('Invalid service address');
  }
  const bracketedHost = hostname.includes(':') && !hostname.startsWith('[') ? `[${hostname}]` : hostname;
  return new URL(`${https ? 'https' : 'http'}://${bracketedHost}:${port}${path.startsWith('/') ? '' : '/'}${path}`);
}

function appiumUrl({server, serverType}: ServiceEndpoint): URL {
  const fields = server[serverType] ?? {};
  const local = serverType === SERVER_TYPES.LOCAL;
  const host = local && fields.host === '0.0.0.0' ? 'localhost' : fields.hostname;
  const {port, path} = fields;
  return endpointUrl(
    typeof host === 'string' && host ? host : DEFAULT_SERVER_PROPS.hostname,
    (typeof port === 'number' || typeof port === 'string') && port ? port : DEFAULT_SERVER_PROPS.port,
    !local && typeof path === 'string' && path ? path : DEFAULT_SERVER_PROPS.path,
    !local && Boolean(fields.ssl),
  );
}

/** A credential-free address suitable for display. */
export function serviceAddress(endpoint: ServiceEndpoint): string {
  const {server, serverType} = endpoint;
  const fields = server[serverType] ?? {};
  try {
    if (isAppiumServer(serverType)) {
      const url = appiumUrl(endpoint);
      return url.origin + url.pathname;
    }
    if (serverType === SERVER_TYPES.SAUCE) {
      if (fields.useSCProxy) {
        const {scHost, scPort, scSsl} = fields;
        const host = typeof scHost === 'string' && scHost ? scHost : 'localhost';
        const port = typeof scPort === 'string' || typeof scPort === 'number' ? Number.parseInt(`${scPort}`, 10) : 0;
        return endpointUrl(host, port || 4445, '/wd/hub', !!scSsl).href;
      }
      const dataCenter = SAUCE_DATA_CENTERS.find(({value}) => value === (fields.dataCenter || 'us-west-1'));
      return dataCenter ? `https://ondemand.${dataCenter.value}.saucelabs.com/wd/hub` : serverType;
    }
    const customUrl = fields.webDriverUrl || fields.url || (fields.useCustomHost && fields.seleniumHost);
    if (typeof customUrl === 'string' && customUrl) {
      // HeadSpin and Astrofarm embed account tokens in the URL path.
      const {origin} = new URL(customUrl);
      return origin === 'null' ? serverType : origin;
    }
    const host = fields.hostname || fields.host;
    if (typeof host === 'string' && host) {
      return new URL(host.includes('://') ? host : `https://${host}`).origin;
    }
  } catch {
    // Keep incomplete or invalid configurations displayable while they are being edited.
  }
  return serverType;
}

function secretFingerprint(value: unknown): string {
  // This is a local comparison key, not storage for credentials or a security mechanism.
  let hash = 0xcbf29ce484222325n;
  if (typeof value === 'string') {
    for (let i = 0; i < value.length; i++) {
      hash = BigInt.asUintN(64, (hash ^ BigInt(value.charCodeAt(i))) * 0x100000001b3n);
    }
  }
  return hash.toString(36);
}

/** Identity is independent of service ID, display name, capability sets, and device history. */
export function serviceIdentity(endpoint: ServiceEndpoint): string {
  const {server, serverType} = endpoint;
  const fields = server[serverType] ?? {};
  if (isAppiumServer(serverType)) {
    try {
      const url = appiumUrl(endpoint);
      const host = isLoopback(url.hostname) ? 'localhost' : url.hostname;
      const path = url.pathname.replace(/\/+$/, '') || '/';
      return JSON.stringify(['appium', url.protocol, host, url.port, path, secretFingerprint(url.search)]);
    } catch {
      return JSON.stringify(['appium', fields.ssl, fields.hostname, fields.port, fields.path]);
    }
  }

  // Vendor setup writes derived host/port/path fields back into legacy settings. Only use
  // provider inputs here so that a pre-launch form matches its saved post-launch configuration.
  let endpointAddress: unknown = '';
  switch (serverType) {
    case SERVER_TYPES.SAUCE:
      endpointAddress = serviceAddress(endpoint);
      break;
    case SERVER_TYPES.EXPERITEST:
    case SERVER_TYPES.MOBITRU:
    case SERVER_TYPES.HEADSPIN:
    case SERVER_TYPES.ASTROFARM:
      endpointAddress = serviceAddress({
        serverType,
        server: {[serverType]: {webDriverUrl: fields.webDriverUrl, url: fields.url}},
      });
      break;
    case SERVER_TYPES.WEBMATE:
      endpointAddress = serviceAddress({
        serverType,
        server: {[serverType]: {useCustomHost: fields.useCustomHost, seleniumHost: fields.seleniumHost}},
      });
      break;
    case SERVER_TYPES.FIREFLINKDEVICEFARM:
    case SERVER_TYPES.ROBOTACTIONS:
      endpointAddress = serviceAddress({serverType, server: {[serverType]: {host: fields.host}}});
      break;
    case SERVER_TYPES.PCLOUDY:
    case SERVER_TYPES.PERFECTO:
      endpointAddress = serviceAddress({serverType, server: {[serverType]: {hostname: fields.hostname}}});
      break;
    case SERVER_TYPES.DEVICEIO: {
      const host =
        process.env.DEVICEIO_WEBDRIVER_URL || process.env.TVLABS_WEBDRIVER_URL || fields.host || 'webdriver.device.io';
      endpointAddress = [
        host,
        fields.port || 4723,
        fields.path || '/',
        !!fields.ssl || host === 'webdriver.device.io' || host === 'appium.tvlabs.ai',
      ];
      break;
    }
  }
  if (serverType === SERVER_TYPES.PERFECTO) {
    endpointAddress = [endpointAddress, fields.port || (fields.ssl ? 443 : 80), !!fields.ssl];
  }
  const account = fields.username || (serverType === SERVER_TYPES.FIREFLINKDEVICEFARM && fields.licenseId);
  const secret = fields.token || fields.apiKey || fields.accessKey || fields.webDriverUrl || fields.url;
  // Mobitru's username is a billing unit (often "personal"), so the key still identifies the account.
  const bySecret =
    !account || serverType === SERVER_TYPES.MOBITRU || (serverType === SERVER_TYPES.MOZARK && fields.token);
  return JSON.stringify([
    serverType,
    endpointAddress,
    account || '',
    bySecret ? secretFingerprint(secret) : '',
    fields.projectId || fields.projectName || '',
  ]);
}

export function createService({name, server, serverType, source}: CreateServiceOptions): Service {
  // SessionBuilder manages a bag of all provider fields. A service only owns its provider and advanced settings.
  const serviceServer: SessionServer = {[serverType]: structuredClone(server[serverType] ?? {})};
  if (serverType === SERVER_TYPES.SAUCE && !serviceServer.sauce?.dataCenter) {
    serviceServer.sauce = {...serviceServer.sauce, dataCenter: SAUCE_DATA_CENTERS[0].value};
  }
  const advanced = server[SERVER_TYPES.ADVANCED];
  if (advanced) {
    serviceServer[SERVER_TYPES.ADVANCED] = structuredClone(advanced);
  }
  return {
    id: getRandomId(),
    name: name?.trim() || (serverType === SERVER_TYPES.LOCAL ? 'Local Appium' : serviceAddress({server, serverType})),
    server: serviceServer,
    serverType,
    source: source ?? (isAppiumServer(serverType) ? (serverType === SERVER_TYPES.LOCAL ? 'local' : 'manual') : 'cloud'),
    capabilities: [],
    devices: [],
  };
}

/** Keep the first configuration for an endpoint, and retain unique capabilities and device history. */
export function deduplicateServices(services: readonly Service[]): Service[] {
  const deduplicated = new Map<string, Service>();
  for (const service of services) {
    const identity = serviceIdentity(service);
    const existing = deduplicated.get(identity);
    if (!existing) {
      deduplicated.set(identity, service);
      continue;
    }
    const capabilities = new Map(existing.capabilities.map((capability) => [capability.id, capability]));
    for (const capability of service.capabilities) {
      if (!capabilities.has(capability.id)) {
        capabilities.set(capability.id, capability);
      }
    }
    const deviceKey = (device: ServiceDevice) => JSON.stringify([device.platform.toLowerCase(), device.id]);
    const devices = new Map(existing.devices.map((device) => [deviceKey(device), device]));
    for (const device of service.devices) {
      const key = deviceKey(device);
      if ((devices.get(key)?.lastUsed ?? -1) < device.lastUsed) {
        devices.set(key, device);
      }
    }
    deduplicated.set(identity, {...existing, capabilities: [...capabilities.values()], devices: [...devices.values()]});
  }
  return [...deduplicated.values()];
}
