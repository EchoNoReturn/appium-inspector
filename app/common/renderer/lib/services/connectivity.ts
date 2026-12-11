import type {IncomingMessage, request as httpRequest} from 'node:http';
import type {RequestOptions} from 'node:https';

import {SAUCE_DATA_CENTERS, SERVER_TYPES} from '../../constants/session-builder.js';
import {DEFAULT_SERVER_PROPS} from '../../constants/webdriver.js';
import i18n from '../../i18next.js';
import {VENDOR_MAP} from '../vendor/map.js';
import {createService, deduplicateServices, endpointUrl, isAppiumServer, isLoopback} from './model.js';
import type {Service} from './types.js';

export interface ServiceStatus {
  state: 'online' | 'offline' | 'not-ready' | 'auth' | 'unknown';
  detail?: string;
  latency?: number;
}

const STATUS_TIMEOUT = 3000;
const MAX_RESPONSE_SIZE = 1024 * 1024;

// These vendors supply credentials only in session capabilities. There is no equivalent HTTP
// credential for a GET status request; do not infer that the user's credentials were rejected.
const SESSION_AUTH_ONLY = new Set<string>([
  SERVER_TYPES.BITBAR,
  SERVER_TYPES.EXPERITEST,
  SERVER_TYPES.MOZARK,
  SERVER_TYPES.PERFECTO,
  SERVER_TYPES.RABBITQA,
  SERVER_TYPES.REMOTETESTKIT,
  SERVER_TYPES.ROBOTQA,
  SERVER_TYPES.TESTCRIBE,
  SERVER_TYPES.WEBMATE,
]);

function appendPath(url: URL, suffix: string): URL {
  const endpoint = new URL(url);
  // Fireflink includes credentials and project routing in the query string.
  endpoint.pathname = `${endpoint.pathname.replace(/\/+$/, '')}/${suffix}`;
  endpoint.hash = '';
  return endpoint;
}

function electronRequest(): typeof httpRequest | undefined {
  const desktop =
    typeof window !== 'undefined' ? (window as Window & {require?: NodeJS.Require; electronIPC?: unknown}) : undefined;
  // The Electron renderer already exposes Node integration. Reusing it for read-only status
  // requests avoids a browser CORS failure when the local Appium server has CORS disabled.
  return desktop?.electronIPC && desktop.require ? desktop.require('node:http').request : undefined;
}

interface ProbeResponse {
  status: number;
  text: string;
}

function fetchInElectron(url: URL, options: RequestOptions, request: typeof httpRequest): Promise<ProbeResponse> {
  return new Promise((resolve, reject) => {
    const consume = (response: IncomingMessage) => {
      const status = response.statusCode ?? 0;
      if (status < 200 || status >= 300) {
        response.destroy();
        resolve({status, text: ''});
        return;
      }
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        text += chunk;
        if (text.length > MAX_RESPONSE_SIZE) {
          response.destroy(new Error('Status response is too large'));
        }
      });
      response.on('end', () => resolve({status, text}));
      response.on('error', reject);
    };
    request(url, options, consume).on('error', reject).end();
  });
}

interface ProbeOptions {
  headers?: Record<string, string>;
  allowUnauthorized?: boolean;
  sessionAuthOnly?: boolean;
  sessionsEndpoint?: boolean;
}

async function probe(url: URL, options: ProbeOptions = {}): Promise<ServiceStatus> {
  const start = performance.now();
  const signal = AbortSignal.timeout(STATUS_TIMEOUT);
  const nodeRequest = electronRequest();
  let response: ProbeResponse;
  try {
    if (nodeRequest) {
      const desktop = window as Window & {require: NodeJS.Require};
      const request = url.protocol === 'https:' ? desktop.require('node:https').request : nodeRequest;
      response = await fetchInElectron(
        url,
        {
          headers: options.headers,
          signal,
          ...(options.allowUnauthorized && url.protocol === 'https:' ? {rejectUnauthorized: false} : {}),
        } as RequestOptions,
        request,
      );
    } else {
      const result = await fetch(url, {
        headers: options.headers,
        signal,
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'manual',
      });
      response = {status: result.status, text: result.ok ? await result.text() : ''};
    }
  } catch (error) {
    if (!nodeRequest && typeof location !== 'undefined' && url.origin !== location.origin) {
      return {
        state: 'unknown',
        detail: 'The browser could not verify the service (cross-origin access or a network error).',
      };
    }
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    return {
      state: 'offline',
      detail: signal.aborted ? 'The service did not respond in time.' : code || 'Could not connect to the service.',
    };
  }

  const latency = Math.round(performance.now() - start);
  if (response.status === 401 || response.status === 403) {
    return options.sessionAuthOnly
      ? {state: 'unknown', detail: 'This provider authenticates when creating a session.', latency}
      : {state: 'auth', detail: `HTTP ${response.status}`, latency};
  }
  if (response.status === 503) {
    return {state: 'not-ready', detail: 'HTTP 503', latency};
  }
  if (response.status < 200 || response.status >= 300) {
    return {
      state: 'unknown',
      detail: response.status ? `HTTP ${response.status}` : 'The status endpoint redirected.',
      latency,
    };
  }

  try {
    const data = JSON.parse(response.text) as {status?: number; value?: {ready?: unknown; build?: {version?: unknown}}};
    if (options.sessionsEndpoint && Array.isArray(data?.value)) {
      return {state: 'online', latency};
    }
    if (typeof data?.value?.ready === 'boolean') {
      return {state: data.value.ready ? 'online' : 'not-ready', latency};
    }
    if (data?.status === 0 && typeof data.value?.build?.version === 'string') {
      return {state: 'online', latency};
    }
  } catch {
    // A successful HTML response from a proxy or unrelated process is not WebDriver status.
  }
  return {state: 'unknown', detail: 'The endpoint did not return a WebDriver status response.', latency};
}

export async function checkService({server, serverType}: Service): Promise<ServiceStatus> {
  const Vendor = VENDOR_MAP[serverType];
  if (!Vendor) {
    return {state: 'unknown', detail: 'Status checks are unavailable for this service type.'};
  }
  const fields = server[serverType] ?? {};
  if (
    serverType === SERVER_TYPES.SAUCE &&
    !fields.useSCProxy &&
    fields.dataCenter &&
    !SAUCE_DATA_CENTERS.some(({value}) => value === fields.dataCenter)
  ) {
    return {state: 'unknown', detail: 'The Sauce Labs data center is invalid.'};
  }

  let properties;
  try {
    // Vendor resolution updates server fields and capability defaults. Give it private copies.
    const activeFields = serverType === SERVER_TYPES.SAUCE ? {dataCenter: 'us-west-1', ...fields} : {...fields};
    properties = await new Vendor({...server, [serverType]: activeFields}, {}).apply();
  } catch {
    return {state: 'unknown', detail: 'Check the service address and authentication settings.'};
  }

  try {
    const {host, port, path, https, username, accessKey} = properties;
    const appium = isAppiumServer(serverType);
    if (!appium && (!host || !port)) {
      return {state: 'unknown', detail: 'The provider did not supply a service address.'};
    }
    const baseUrl = endpointUrl(
      host || DEFAULT_SERVER_PROPS.hostname,
      port || DEFAULT_SERVER_PROPS.port,
      path || DEFAULT_SERVER_PROPS.path,
      https,
    );
    const headers = {...properties.headers};
    if (username && accessKey && !Object.keys(headers).some((name) => name.toLowerCase() === 'authorization')) {
      const bytes = new TextEncoder().encode(`${username}:${accessKey}`);
      headers.Authorization = `Basic ${btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))}`;
    }
    const options = {
      headers,
      sessionAuthOnly: SESSION_AUTH_ONLY.has(serverType),
      allowUnauthorized: server[SERVER_TYPES.ADVANCED]?.allowUnauthorized === true,
    };
    const status = await probe(appendPath(baseUrl, 'status'), options);
    if (serverType !== SERVER_TYPES.TESTMUAI || status.state !== 'unknown') {
      return status;
    }
    // TestMu AI exposes a separate read-only Inspector session-list API. Use the same host
    // derivation as SessionBuilder, while restricting the probe to the configured provider.
    const apiUrl = new URL(baseUrl);
    apiUrl.hostname = apiUrl.hostname
      .replace(/^mobile-hub\./, 'api.')
      .replace(/^mobile-hub-/, 'api-')
      .replace(/^hub-/, 'api-');
    apiUrl.pathname = '/automation/api/v1/appium/inspector/sessions';
    const [api, hub] = await Promise.all([
      probe(apiUrl, {...options, sessionsEndpoint: true}),
      probe(appendPath(baseUrl, 'sessions'), {...options, sessionsEndpoint: true}),
    ]);
    return [api, hub].find(({state}) => state === 'online') ?? [api, hub].find(({state}) => state === 'auth') ?? status;
  } catch {
    return {state: 'unknown', detail: 'The service address or headers are invalid.'};
  }
}

export async function discoverLocalServices(): Promise<Service[]> {
  const targets: {hostname: string; port: number; ssl: boolean}[] = ['127.0.0.1', '[::1]'].map((hostname) => ({
    hostname,
    port: DEFAULT_SERVER_PROPS.port,
    ssl: false,
  }));
  if (typeof location !== 'undefined' && isLoopback(location.hostname)) {
    const {hostname, pathname, protocol, port} = location;
    if ((protocol === 'http:' || protocol === 'https:') && /^\/inspector(?:\/|$)/.test(pathname)) {
      targets.unshift({hostname, port: Number(port) || (protocol === 'https:' ? 443 : 80), ssl: protocol === 'https:'});
    } else if (!targets.some((target) => target.hostname === hostname)) {
      targets.unshift({hostname, port: DEFAULT_SERVER_PROPS.port, ssl: false});
    }
  }
  const uniqueTargets = new Map(targets.map((target) => [JSON.stringify(target), target]));
  const results = await Promise.all(
    [...uniqueTargets.values()].flatMap((target) =>
      ['/', '/wd/hub'].map(async (path) => {
        const service = createService({
          name:
            path === '/'
              ? i18n.t('serviceDiscoveredName', 'Local Appium')
              : i18n.t('serviceDiscoveredLegacyName', 'Local Appium (legacy base path)'),
          source: 'local',
          serverType: SERVER_TYPES.REMOTE,
          server: {remote: {...target, path}},
        });
        const {state} = await checkService(service);
        return state === 'online' || state === 'not-ready' ? {...service, inventoryIsLocal: true} : undefined;
      }),
    ),
  );
  return deduplicateServices(results.filter((service) => service !== undefined));
}
