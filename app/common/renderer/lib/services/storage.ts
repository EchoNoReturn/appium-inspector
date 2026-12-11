import {SAVED_SERVICES, SESSION_SERVER_PARAMS, SESSION_SERVER_TYPE} from '../../../shared/setting-defs.js';
import {DEFAULT_SESSION_NAME, SERVER_TYPES} from '../../constants/session-builder.js';
import type {ServerType} from '../../constants/session-builder.js';
import {getSetting, setSetting} from '../../polyfills.js';
import type {SavedSession, SessionServer} from '../../types/session.js';
import {createService, deduplicateServices, isAppiumServer, serviceIdentity} from './model.js';
import type {Service, ServiceCapability, ServiceDevice, ServiceSettings} from './types.js';

interface LegacySettings {
  savedSessions?: SavedSession[] | null;
  server?: SessionServer | null;
  serverType?: ServerType | null;
}

let pending: Promise<unknown> = Promise.resolve();

function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const previous = pending;
  const next = (async () => {
    await previous;
    return navigator.locks ? navigator.locks.request(SAVED_SERVICES, operation) : operation();
  })();
  pending = (async () => {
    try {
      await next;
    } catch {
      // A failed operation must not prevent later writes.
    }
  })();
  return next;
}

function isServerType(value: ServerType | null | undefined): value is ServerType {
  return value != null && value !== SERVER_TYPES.ADVANCED && Object.values(SERVER_TYPES).includes(value);
}

function deviceCandidate({id, caps}: ServiceCapability): ServiceDevice | undefined {
  const values = new Map(caps.filter(({enabled}) => enabled !== false).map(({name, value}) => [name, value]));
  const options = values.get('appium:options');
  let appiumOptions: Record<string, unknown> = {};
  try {
    appiumOptions = (typeof options === 'string' ? JSON.parse(options) : options) ?? {};
  } catch {
    // Older capability sets may contain an invalid JSON row.
  }
  const read = (name: string) => appiumOptions[name] ?? values.get(`appium:${name}`) ?? values.get(name);
  const deviceId = read('udid') || read('avd');
  if (typeof deviceId !== 'string' || !deviceId.trim() || deviceId.trimStart().startsWith('<')) {
    return undefined;
  }
  const name = read('deviceName');
  const platform = values.get('platformName') || appiumOptions.platformName;
  return {
    id: deviceId.trim(),
    name: typeof name === 'string' && name ? name : deviceId,
    platform: typeof platform === 'string' ? platform : '',
    capabilityId: id,
    caps: structuredClone(caps),
    lastUsed: 0,
  };
}

export function loadServices({savedSessions, server, serverType}: LegacySettings): Promise<Service[]> {
  return serialize(async () => {
    const settings = structuredClone(await getSetting(SAVED_SERVICES)) as ServiceSettings;
    const services = deduplicateServices(settings.services);
    const byIdentity = new Map(services.map((service) => [serviceIdentity(service), service]));
    const imported = new Set(settings.importedSessionIds);
    let changed = services.length !== settings.services.length;

    for (const session of savedSessions ?? []) {
      if (
        !session?.uuid ||
        imported.has(session.uuid) ||
        !isServerType(session.serverType) ||
        !session.server ||
        !Array.isArray(session.caps)
      ) {
        continue;
      }
      // Remember imports independently of the service/capability ID so removed or edited entries stay removed or edited.
      imported.add(session.uuid);
      changed = true;
      if (services.some(({capabilities}) => capabilities.some(({id}) => id === session.uuid))) {
        continue;
      }
      const candidate = createService(session);
      const identity = serviceIdentity(candidate);
      const service = byIdentity.get(identity) ?? candidate;
      if (service === candidate) {
        services.push(service);
        byIdentity.set(identity, service);
      }
      const capability = {
        id: session.uuid,
        name: session.name?.trim() || DEFAULT_SESSION_NAME,
        caps: structuredClone(session.caps),
      };
      service.capabilities.push(capability);
      const device = deviceCandidate(capability);
      if (
        device &&
        !service.devices.some(
          ({id, platform}) => id === device.id && platform.toLowerCase() === device.platform.toLowerCase(),
        )
      ) {
        service.devices.push(device);
      }
    }

    if (!settings.migratedLastServer) {
      // The reducer is seeded even before any session has been launched. Read the setting to
      // distinguish an unconfigured Inspector from a previously used endpoint with default fields.
      const lastServer = (await getSetting(SESSION_SERVER_PARAMS)) as SessionServer | null;
      const lastType = ((await getSetting(SESSION_SERVER_TYPE)) ?? serverType) as ServerType | null;
      const explicitFields =
        isServerType(serverType) &&
        Object.values(server?.[serverType] ?? {}).some((value) => value != null && value !== '');
      const previous = lastServer ?? (explicitFields ? server : null);
      const previousType = lastServer ? lastType : serverType;
      if (previous && isServerType(previousType) && (previous[previousType] || isAppiumServer(previousType))) {
        const service = createService({server: previous, serverType: previousType});
        if (!byIdentity.has(serviceIdentity(service))) {
          services.push(service);
        }
        settings.migratedLastServer = true;
        changed = true;
      }
    }
    if (changed) {
      await setSetting(SAVED_SERVICES, {...settings, services, importedSessionIds: [...imported]});
    }
    return services;
  });
}

export function updateSavedServices(update: (services: Service[]) => Service[]): Promise<Service[]> {
  return serialize(async () => {
    const settings = (await getSetting(SAVED_SERVICES)) as ServiceSettings;
    const next = update(settings.services);
    if (next === settings.services) {
      return next;
    }
    const services = structuredClone(deduplicateServices(next));
    await setSetting(SAVED_SERVICES, {...settings, services});
    return services;
  });
}
