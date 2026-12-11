import {
  IconActivity,
  IconChevronRight,
  IconCloud,
  IconDeviceDesktop,
  IconPencil,
  IconPlus,
  IconRadar,
  IconRefresh,
  IconScan,
  IconServer,
} from '@tabler/icons-react';
import {Alert, Button, Drawer, Empty, Modal, Space, Spin, Tooltip, theme} from 'antd';
import {useCallback, useEffect, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';

import {getCapsObject} from '../../../actions/SessionBuilder.js';
import {
  checkService,
  discoverLocalServices,
  loadServices,
  serviceAddress,
  serviceIdentity,
  updateSavedServices,
} from '../../../lib/services/index.js';
import type {Service} from '../../../lib/services/index.js';
import {isLoopback} from '../../../lib/services/model.js';
import {getRandomId} from '../../../utils/other.js';
import AppSettings from '../AppSettings/AppSettings.jsx';
import AttachToSession from '../AttachToSessionTab/AttachToSession.jsx';
import CapabilityForm from './CapabilityForm.js';
import {getDeviceTools} from './device-tools.js';
import type {DeviceInventory} from './device-tools.js';
import DeviceTools from './DeviceTools.js';
import ServiceForm from './ServiceForm.js';

import styles from './ServiceWorkspace.module.css';

type Capability = Service['capabilities'][number];
type RecentDevice = Service['devices'][number];
type Status = Awaited<ReturnType<typeof checkService>>;
type InitialSettings = Parameters<typeof loadServices>[0];
type Connection = Pick<Service, 'server' | 'serverType'>;

interface Props {
  builder: InitialSettings & {
    newSessionLoading?: boolean;
    gettingSessions: boolean;
    runningAppiumSessions: unknown[];
    clearRunningSessions: () => void;
    getRunningSessions: (service: Connection) => Promise<void>;
  };
  loadNewSession: (
    caps: Capability['caps'] | null,
    id: string | null,
    service: Connection & {onSessionCreated?: (caps: Record<string, unknown>) => Promise<void> | undefined},
  ) => Promise<boolean>;
  openClassic: () => void;
}

export default function ServiceWorkspace({builder, loadNewSession, openClassic}: Props) {
  const {t} = useTranslation();
  const {token} = theme.useToken();
  const tools = getDeviceTools();
  const [page, setPage] = useState<'services' | 'tools'>('services');
  const [services, setServices] = useState<Service[]>([]);
  const servicesRef = useRef<Service[]>([]);
  const [statuses, setStatuses] = useState<Record<string, Status>>({});
  const [checking, setChecking] = useState<Set<string>>(new Set());
  const statusRequests = useRef(new Map<string, symbol>());
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [selectedId, setSelectedId] = useState<string>();
  const [serviceForm, setServiceForm] = useState<true | Service>();
  const [capabilityForm, setCapabilityForm] = useState<true | Capability>();
  const [attach, setAttach] = useState(false);
  const [connecting, setConnecting] = useState('');
  const connectingRef = useRef(false);
  const [connectionFailed, setConnectionFailed] = useState(false);
  const [inventory, setInventory] = useState<DeviceInventory>();
  const [checkingDevices, setCheckingDevices] = useState(false);
  const deviceRequest = useRef(false);
  const [lastChecks, setLastChecks] = useState<Record<string, number>>({});
  const selected = services.find(({id}) => id === selectedId);
  const savedSettings = useRef<InitialSettings>(builder);
  const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

  const updateServices = useCallback(async (update: (current: Service[]) => Service[]) => {
    const next = await updateSavedServices(update);
    servicesRef.current = next;
    setServices(next);
  }, []);

  const testConnection = useCallback(async (service: Service) => {
    const request = Symbol();
    statusRequests.current.set(service.id, request);
    setChecking((current) => new Set([...current, service.id]));
    const result = await checkService(service).catch((): Status => ({state: 'unknown'}));
    if (statusRequests.current.get(service.id) === request) {
      const checkedAt = Date.now();
      setLastChecks((current) => ({...current, [service.id]: checkedAt}));
      setStatuses((current) => ({...current, [service.id]: result}));
      setChecking((current) => {
        const next = new Set(current);
        next.delete(service.id);
        return next;
      });
    }
  }, []);

  const refreshLocal = useCallback(async () => {
    setRefreshing(true);
    setError('');
    try {
      const discovered = await discoverLocalServices();
      await updateServices((current) => {
        const identities = new Set(discovered.map(serviceIdentity));
        const currentIdentities = new Set(current.map(serviceIdentity));
        const missing = discovered.filter((service) => !currentIdentities.has(serviceIdentity(service)));
        const legacy = current.filter(
          (service) => service.inventoryIsLocal === undefined && identities.has(serviceIdentity(service)),
        );
        return missing.length || legacy.length
          ? [
              ...missing,
              ...current.map((service) => (legacy.includes(service) ? {...service, inventoryIsLocal: true} : service)),
            ]
          : current;
      });
      await Promise.all(servicesRef.current.filter(({source}) => source === 'local').map(testConnection));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setRefreshing(false);
    }
  }, [testConnection, updateServices]);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const saved = await loadServices(savedSettings.current);
        if (active) {
          servicesRef.current = saved;
          setServices(saved);
          void Promise.all(saved.map(testConnection));
          void refreshLocal();
        }
      } catch (err) {
        if (active) {
          setError(errorText(err));
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [refreshLocal, testConnection]);

  const refreshDevices = useCallback(async () => {
    if (!tools || deviceRequest.current) {
      return;
    }
    deviceRequest.current = true;
    setCheckingDevices(true);
    try {
      setInventory(await tools.listLocalDevices());
    } catch (err) {
      setInventory({devices: [], checkedPlatforms: [], errors: [errorText(err)]});
    } finally {
      setCheckingDevices(false);
      deviceRequest.current = false;
    }
  }, [tools]);

  const usesLocalInventory = Boolean(tools && selected?.inventoryIsLocal);
  const selectedAddress = selected && serviceAddress(selected);
  const canEnableLocalInventory = Boolean(
    tools &&
    !usesLocalInventory &&
    selected?.source !== 'cloud' &&
    selectedAddress &&
    URL.canParse(selectedAddress) &&
    isLoopback(new URL(selectedAddress).hostname),
  );
  useEffect(() => {
    if (!usesLocalInventory) {
      return;
    }
    void refreshDevices();
    const id = window.setInterval(() => void refreshDevices(), 15000);
    return () => window.clearInterval(id);
  }, [selectedId, usesLocalInventory, refreshDevices]);

  const connectionLabels = {
    online: t('serviceOnline', 'Reachable'),
    offline: t('serviceOffline', 'Unreachable'),
    auth: t('serviceAuth', 'Authentication required'),
    'not-ready': t('serviceNotReady', 'Not ready'),
    unknown: t('serviceUnknown', 'Could not verify'),
  };
  const deviceLabels = {
    online: t('serviceDeviceOnline', 'Online'),
    offline: t('serviceDeviceOffline', 'Offline'),
    unauthorized: t('serviceDeviceUnauthorized', 'Unauthorized'),
    unknown: t('serviceDeviceUnknown', 'Status unknown'),
  };
  const serviceStatus = (service: Service) => {
    const status = statuses[service.id];
    const pending = checking.has(service.id) || !status;
    return (
      <span className={`${styles.status} ${styles[pending ? 'unknown' : status.state]}`} title={status?.detail}>
        <span className={styles.dot} />
        {pending ? t('serviceChecking', 'Checking…') : connectionLabels[status.state]}
      </span>
    );
  };
  const openService = (service: Service) => {
    setSelectedId(service.id);
    setConnectionFailed(false);
  };

  const recordDevice = (service: Service, capability: Capability, returned: Record<string, unknown>) => {
    const requested = getCapsObject(capability.caps) as Record<string, unknown>;
    const platform = [returned.platformName, requested.platformName].find((value) => typeof value === 'string') ?? '';
    const options = requested['appium:options'] as Record<string, unknown> | undefined;
    const requestedId = options?.udid || options?.['appium:udid'] || requested['appium:udid'] || requested.udid;
    const avd = options?.avd || options?.['appium:avd'] || requested['appium:avd'] || requested.avd;
    const actualId = returned['appium:udid'] || returned.udid || returned['appium:deviceUDID'] || returned.deviceUDID;
    const id = avd || actualId || requestedId;
    if (typeof id !== 'string' || !id || id.startsWith('<')) {
      return;
    }
    const known = usesLocalInventory
      ? inventory?.devices.find((device) => device.id === id || device.avd === id)
      : undefined;
    const caps =
      service.source !== 'cloud' && !avd && !requestedId && typeof actualId === 'string'
        ? [
            ...capability.caps,
            {id: getRandomId(), name: 'appium:udid', type: 'text' as const, value: actualId, enabled: true},
          ]
        : capability.caps;
    const device: RecentDevice = {
      id,
      platform,
      capabilityId: capability.id,
      caps,
      lastUsed: Date.now(),
      name:
        known?.name ??
        [returned['appium:deviceName'], returned.deviceName, requested['appium:deviceName'], requested.deviceName].find(
          (value): value is string => typeof value === 'string' && !!value.trim(),
        ) ??
        id,
    };
    return updateServices((current) =>
      current.map((entry) =>
        entry.id === service.id
          ? {
              ...entry,
              devices: [
                device,
                ...entry.devices.filter(
                  (old) => old.id !== id || old.platform.toLowerCase() !== platform.toLowerCase(),
                ),
              ],
            }
          : entry,
      ),
    );
  };

  const connect = async (
    service: Service,
    capability?: Capability,
    attachId: string | null = null,
    key = capability?.id ?? 'attach',
  ) => {
    if (connectingRef.current) {
      return;
    }
    connectingRef.current = true;
    setConnecting(key);
    setConnectionFailed(false);
    try {
      const opened = await loadNewSession(capability?.caps ?? null, attachId, {
        server: service.server,
        serverType: service.serverType,
        onSessionCreated: capability ? (caps) => recordDevice(service, capability, caps) : undefined,
      });
      setConnectionFailed(!opened);
    } catch (err) {
      setConnectionFailed(true);
      setError(errorText(err));
    } finally {
      setConnecting('');
      connectingRef.current = false;
    }
  };

  const selectCapability = async (capability: Capability, connectNow: boolean) => {
    if (!selected) {
      return;
    }
    await updateServices((current) =>
      current.map((service) => {
        if (service.id !== selected.id) {
          return service;
        }
        const exists = service.capabilities.some(({id}) => id === capability.id);
        return {
          ...service,
          capabilities: exists
            ? service.capabilities.map((item) => (item.id === capability.id ? capability : item))
            : [...service.capabilities, capability],
        };
      }),
    );
    setCapabilityForm(undefined);
    if (connectNow) {
      await connect(selected, capability);
    }
  };

  const openAttach = async () => {
    if (!selected) {
      return;
    }
    builder.clearRunningSessions();
    setAttach(true);
    try {
      await builder.getRunningSessions(selected);
    } catch (err) {
      setError(errorText(err));
    }
  };

  const serviceCount = services.length;
  const recentDevices = selected?.devices.filter(({lastUsed}) => lastUsed > 0) ?? [];
  const onlineCount = services.filter(({id}) => statuses[id]?.state === 'online').length;
  const busy = Boolean(connecting || builder.newSessionLoading);
  const recentStatus = (device: RecentDevice) => {
    if (!usesLocalInventory || !inventory) {
      return 'unknown';
    }
    const found = inventory.devices.find(
      ({id, avd, platform}) =>
        platform.toLowerCase() === device.platform.toLowerCase() && (id === device.id || avd === device.id),
    );
    return (
      found?.status ??
      (inventory.checkedPlatforms.some((platform) => platform.toLowerCase() === device.platform.toLowerCase())
        ? 'offline'
        : 'unknown')
    );
  };
  const serviceOrigin = (source: Service['source']) =>
    ({
      cloud: t('serviceCloudOrigin', 'Cloud service'),
      local: t('serviceLocalOrigin', 'Local · Discovered'),
      manual: t('serviceRemoteOrigin', 'Appium · Manual'),
    })[source];

  return (
    <div className={styles.workspace} style={{color: token.colorText}}>
      <header className={styles.header}>
        <div className={styles.brand}>
          <span>
            <IconScan size={19} />
          </span>
          Appium Inspector
        </div>
        <nav aria-label={t('serviceWorkspace', 'Service workspace')}>
          <button
            className={page === 'services' ? styles.activeTab : ''}
            aria-current={page === 'services' ? 'page' : undefined}
            onClick={() => setPage('services')}
          >
            {t('serviceNav', 'Services')}
          </button>
          {tools && (
            <button
              className={page === 'tools' ? styles.activeTab : ''}
              aria-current={page === 'tools' ? 'page' : undefined}
              onClick={() => setPage('tools')}
            >
              {t('serviceTools', 'Device tools')}
            </button>
          )}
        </nav>
        <AppSettings />
      </header>
      <main className={styles.main}>
        {page === 'tools' ? (
          <DeviceTools />
        ) : (
          <>
            <div className={styles.toolbar}>
              <h1>
                {t('serviceCount', '{{count}} services, {{online}} reachable', {
                  count: serviceCount,
                  online: onlineCount,
                })}
              </h1>
              <Space wrap>
                <Button
                  loading={refreshing}
                  disabled={loading}
                  icon={<IconRefresh size={17} />}
                  onClick={() => void refreshLocal()}
                >
                  {t('serviceRefreshLocal', 'Refresh local services')}
                </Button>
                <Button type="primary" icon={<IconPlus size={17} />} onClick={() => setServiceForm(true)}>
                  {t('serviceAdd', 'Add service')}
                </Button>
              </Space>
            </div>
            {error && (
              <Alert
                title={error}
                className={styles.notice}
                type="error"
                showIcon
                closable
                onClose={() => setError('')}
              />
            )}
            <Spin spinning={loading}>
              <section className={styles.list} aria-label={t('serviceNav', 'Services')}>
                <div className={styles.listHeader} aria-hidden="true">
                  <span>{t('serviceColumnName', 'Service name')}</span>
                  <span>{t('serviceEndpoint', 'Endpoint')}</span>
                  <span>{t('serviceConnection', 'Connection')}</span>
                </div>
                {services.map((service) => {
                  const Icon =
                    service.source === 'local'
                      ? IconDeviceDesktop
                      : service.source === 'cloud'
                        ? IconCloud
                        : IconServer;
                  return (
                    <button
                      key={service.id}
                      type="button"
                      className={`${styles.serviceRow} ${selectedId === service.id ? styles.selectedRow : ''}`}
                      onClick={() => openService(service)}
                      aria-haspopup="dialog"
                    >
                      <span className={styles.serviceName}>
                        <span className={styles.serviceIcon}>
                          <Icon size={20} />
                        </span>
                        <span>
                          <strong>{service.name}</strong>
                          <small>{serviceOrigin(service.source)}</small>
                        </span>
                      </span>
                      <code className={styles.address} title={serviceAddress(service)}>
                        {serviceAddress(service)}
                      </code>
                      {serviceStatus(service)}
                      <IconChevronRight size={17} />
                    </button>
                  );
                })}
                {!services.length && (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description={
                      refreshing
                        ? t('serviceChecking', 'Checking…')
                        : t('serviceEmpty', 'No services found. Start Appium locally or add a service to get started.')
                    }
                  />
                )}
              </section>
            </Spin>
            <Alert
              type="info"
              className={styles.notice}
              showIcon
              icon={<IconRadar size={20} />}
              title={t('serviceLocalDiscovery', 'Local discovery')}
              description={t(
                'serviceLocalDiscoveryDetail',
                'Checks port 4723 on this computer. Add other hosts, ports, or custom paths manually.',
              )}
            />
            <Button type="link" className={styles.classic} onClick={openClassic}>
              {t('serviceClassic', 'Open classic builder and import options')}
            </Button>
          </>
        )}
      </main>
      <Drawer
        open={!!selected}
        size="min(460px, 100vw)"
        placement="right"
        closable={false}
        className={styles.drawer}
        rootClassName={styles.drawerRoot}
        styles={{wrapper: {top: 64}, mask: {top: 64}, body: {padding: 0}}}
        aria-label={selected?.name}
        onClose={() => {
          if (!busy) {
            setSelectedId(undefined);
          }
        }}
        footer={
          selected && (
            <Button type="link" disabled={busy} onClick={openAttach}>
              {t('attachToSession')}
            </Button>
          )
        }
      >
        {selected && (
          <>
            <div className={styles.drawerHeader}>
              <div className={styles.drawerTitleRow}>
                <h2>{selected.name}</h2>
                {serviceStatus(selected)}
                <div className={styles.drawerActions}>
                  <Button
                    icon={<IconActivity size={17} />}
                    loading={checking.has(selected.id)}
                    onClick={() => void testConnection(selected)}
                  >
                    {t('serviceTestShort', 'Test connection')}
                  </Button>
                  <Tooltip title={t('serviceEdit', 'Edit service')}>
                    <Button
                      aria-label={t('serviceEdit', 'Edit service')}
                      icon={<IconPencil size={17} />}
                      onClick={() => setServiceForm(selected)}
                    />
                  </Tooltip>
                  <Button type="text" disabled={busy} aria-label={t('Close')} onClick={() => setSelectedId(undefined)}>
                    ×
                  </Button>
                </div>
              </div>
              <code className={styles.address}>{serviceAddress(selected)}</code>
              <small className={styles.muted} role="status">
                {lastChecks[selected.id]
                  ? t('serviceCheckedAt', 'Last checked {{time}}', {
                      time: new Date(lastChecks[selected.id]).toLocaleTimeString(),
                    })
                  : ''}
                {statuses[selected.id]?.latency !== undefined ? ` · ${statuses[selected.id].latency} ms` : ''}
              </small>
              {statuses[selected.id]?.detail && statuses[selected.id].state !== 'online' && (
                <small className={styles.muted}>{statuses[selected.id].detail}</small>
              )}
            </div>
            <div className={styles.drawerContent}>
              {connectionFailed && !attach && (
                <Alert
                  type="error"
                  showIcon
                  title={t(
                    'serviceConnectionFailed',
                    'Could not open the session. Retry or edit its capability configuration.',
                  )}
                />
              )}
              <section>
                <div className={styles.sectionHeading}>
                  <h3>{t('serviceRecent', 'Recently used devices')}</h3>
                  {usesLocalInventory && (
                    <Button type="link" loading={checkingDevices} onClick={() => void refreshDevices()}>
                      {t('serviceRefreshDevices', 'Refresh devices')}
                    </Button>
                  )}
                </div>
                <p className={styles.muted}>
                  {usesLocalInventory
                    ? t('serviceClickDevice', 'Select a device to connect with its last successful configuration.')
                    : canEnableLocalInventory
                      ? t(
                          'serviceLocalInventoryDisabled',
                          'Enable “Use devices detected on this computer” in Edit Service to find connected phones.',
                        )
                      : t(
                          'serviceUnknownInventory',
                          'This service has no device inventory available. You can still try connecting with the last configuration.',
                        )}
                </p>
                {usesLocalInventory && !!inventory?.errors.length && (
                  <Alert
                    type="warning"
                    title={t('serviceInventoryLimited', 'Some device states could not be verified.')}
                    description={inventory.errors.join(' · ')}
                  />
                )}
                {!recentDevices.length ? (
                  <div className={styles.emptyDevices}>
                    {t('serviceNoHistory', 'No recent devices. Create a capability configuration to connect.')}
                  </div>
                ) : (
                  <div className={styles.deviceList}>
                    {recentDevices.map((device) => {
                      const state = recentStatus(device);
                      const key = `${device.platform}:${device.id}`;
                      const capabilityName =
                        selected.capabilities.find(({id}) => id === device.capabilityId)?.name ?? device.name;
                      return (
                        <button
                          className={styles.deviceRow}
                          key={key}
                          disabled={busy || state === 'offline' || state === 'unauthorized'}
                          onClick={() =>
                            void connect(
                              selected,
                              {id: device.capabilityId, name: capabilityName, caps: device.caps},
                              null,
                              key,
                            )
                          }
                        >
                          <span className={`${styles.dot} ${styles[state]}`} />
                          <span className={styles.deviceName}>
                            <strong>{device.name}</strong>
                            <small>
                              {device.id} · {capabilityName}
                            </small>
                          </span>
                          <span className={styles[state]}>
                            {checkingDevices && state === 'unknown'
                              ? t('serviceChecking', 'Checking…')
                              : deviceLabels[state]}
                          </span>
                          {connecting === key ? <Spin size="small" /> : <IconChevronRight size={16} />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
              <section>
                <div className={styles.sectionHeading}>
                  <h3>{t('serviceCapabilities', 'Capability configurations')}</h3>
                  <Button
                    type="primary"
                    icon={<IconPlus size={17} />}
                    disabled={busy}
                    onClick={() => setCapabilityForm(true)}
                  >
                    {t('serviceNewCapability', 'New capability')}
                  </Button>
                </div>
                {!!selected.capabilities.length && (
                  <div className={styles.deviceList}>
                    {selected.capabilities.map((capability) => {
                      const caps = getCapsObject(capability.caps);
                      return (
                        <button
                          key={capability.id}
                          className={styles.capabilityRow}
                          disabled={busy}
                          onClick={() => setCapabilityForm(capability)}
                        >
                          <strong>{capability.name}</strong>
                          <small>{String(caps['appium:automationName'] ?? caps.automationName ?? '')}</small>
                          <IconChevronRight size={16} />
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          </>
        )}
      </Drawer>
      {serviceForm && (
        <ServiceForm
          service={serviceForm === true ? undefined : serviceForm}
          services={services}
          onClose={() => setServiceForm(undefined)}
          onSave={async (service) => {
            await updateServices((current) => {
              const identity = serviceIdentity(service);
              if (current.some((entry) => entry.id !== service.id && serviceIdentity(entry) === identity)) {
                throw new Error(t('workspaceServiceDuplicate', 'A service with this connection is already saved.'));
              }
              return current.some(({id}) => id === service.id)
                ? current.map((previous) =>
                    previous.id === service.id
                      ? {...service, capabilities: previous.capabilities, devices: previous.devices}
                      : previous,
                  )
                : [...current, service];
            });
            builder.clearRunningSessions();
            setServiceForm(undefined);
            openService(service);
            void testConnection(service);
          }}
        />
      )}
      {selected && capabilityForm && (
        <CapabilityForm
          service={selected}
          capability={capabilityForm === true ? undefined : capabilityForm}
          devices={usesLocalInventory ? (inventory?.devices ?? []) : []}
          onClose={() => setCapabilityForm(undefined)}
          onSave={selectCapability}
          onDelete={async (capabilityId) => {
            await updateServices((current) =>
              current.map((service) =>
                service.id === selected.id
                  ? {
                      ...service,
                      capabilities: service.capabilities.filter(({id}) => id !== capabilityId),
                      devices: service.devices.filter((device) => device.capabilityId !== capabilityId),
                    }
                  : service,
              ),
            );
            setCapabilityForm(undefined);
          }}
        />
      )}
      {selected && attach && (
        <Modal centered open width={760} title={t('attachToSession')} footer={null} onCancel={() => setAttach(false)}>
          {connectionFailed && (
            <Alert
              type="error"
              showIcon
              title={t(
                'serviceConnectionFailed',
                'Could not open the session. Retry or edit its capability configuration.',
              )}
            />
          )}
          <Spin spinning={busy}>
            <AttachToSession
              serverType={selected.serverType}
              runningAppiumSessions={builder.runningAppiumSessions}
              gettingSessions={builder.gettingSessions}
              getRunningSessions={() => builder.getRunningSessions(selected)}
              loadNewSession={(_caps: null, id: string) => connect(selected, undefined, id)}
            />
          </Spin>
        </Modal>
      )}
    </div>
  );
}
