import {Alert, Button, Checkbox, Input, Modal, Radio, Select, Typography} from 'antd';
import {useId, useState} from 'react';
import {useTranslation} from 'react-i18next';

import {SERVER_TYPES} from '../../../constants/session-builder.js';
import type {ServerType} from '../../../constants/session-builder.js';
import {DEFAULT_SERVER_PROPS} from '../../../constants/webdriver.js';
import type {Service} from '../../../lib/services/index.js';
import {checkService, createService, serviceAddress, serviceIdentity} from '../../../lib/services/index.js';
import AdvancedServerParams from '../ServerDetails/AdvancedServerParams.jsx';
import CloudProviders from '../ServerDetails/CloudProviders.jsx';

import styles from './Forms.module.css';

type Props = {
  service?: Service;
  services: Service[];
  onSave: (service: Service) => Promise<void>;
  onClose: () => void;
};

const providerNames: Partial<Record<string, string>> = {
  [SERVER_TYPES.ASTROFARM]: 'Astrofarm',
  [SERVER_TYPES.BITBAR]: 'BitBar',
  [SERVER_TYPES.BROWSERSTACK]: 'BrowserStack',
  [SERVER_TYPES.DEVICEIO]: 'Device.io',
  [SERVER_TYPES.EXPERITEST]: 'Experitest',
  [SERVER_TYPES.FIREFLINKDEVICEFARM]: 'Fireflink Device Farm',
  [SERVER_TYPES.HEADSPIN]: 'HeadSpin',
  [SERVER_TYPES.KOBITON]: 'Kobiton',
  [SERVER_TYPES.MOBITRU]: 'Mobitru',
  [SERVER_TYPES.MOZARK]: 'Mozark',
  [SERVER_TYPES.PCLOUDY]: 'pCloudy',
  [SERVER_TYPES.PERFECTO]: 'Perfecto',
  [SERVER_TYPES.RABBITQA]: 'RabbitQA',
  [SERVER_TYPES.REMOTETESTKIT]: 'RemoteTestKit',
  [SERVER_TYPES.ROBOTACTIONS]: 'RobotActions',
  [SERVER_TYPES.ROBOTQA]: 'RobotQA',
  [SERVER_TYPES.SAUCE]: 'Sauce Labs',
  [SERVER_TYPES.TESTCRIBE]: 'Testcribe',
  [SERVER_TYPES.TESTINGBOT]: 'TestingBot',
  [SERVER_TYPES.TESTMUAI]: 'TestMu AI',
  [SERVER_TYPES.WEBMATE]: 'webmate',
};

const providerOptions = (Object.keys(CloudProviders) as ServerType[])
  .map((value) => ({value, label: providerNames[value] ?? value}))
  .sort((left, right) => left.label.localeCompare(right.label));

function validHost(host: string) {
  if (!host || /[\s/\\?#%@]/.test(host) || (host.includes(':') && !/^\[[\da-f:.]+\]$/i.test(host))) {
    return false;
  }
  try {
    return Boolean(new URL(`http://${host}`).hostname);
  } catch {
    return false;
  }
}

function isLoopback(host: string) {
  if (!validHost(host)) {
    return false;
  }
  const hostname = new URL(`http://${host}`).hostname;
  return /^(localhost\.?|127\.0\.0\.1|\[::1\])$/.test(hostname);
}

function initialServer(service?: Service): Service['server'] {
  const server = service?.server;
  const legacyLocal = service?.serverType === SERVER_TYPES.LOCAL ? server?.local : undefined;
  return {
    ...server,
    remote: {
      hostname: DEFAULT_SERVER_PROPS.hostname,
      port: DEFAULT_SERVER_PROPS.port,
      path: DEFAULT_SERVER_PROPS.path,
      ...legacyLocal,
      ...(legacyLocal?.host === '0.0.0.0' ? {hostname: 'localhost'} : {}),
      ...server?.remote,
    },
    advanced: {...server?.advanced},
    sauce: {dataCenter: 'us-west-1', ...server?.sauce},
  };
}

function inputValue(value: unknown) {
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

const ServiceForm = ({service, services, onSave, onClose}: Props) => {
  const {t} = useTranslation();
  const id = useId();
  const [server, setServer] = useState(() => initialServer(service));
  const [kind, setKind] = useState<'appium' | 'cloud'>(service?.source === 'cloud' ? 'cloud' : 'appium');
  const [provider, setProvider] = useState<ServerType>(
    service?.source === 'cloud' ? service.serverType : SERVER_TYPES.BROWSERSTACK,
  );
  const [name, setName] = useState(service?.name ?? '');
  const [inventoryIsLocal, setInventoryIsLocal] = useState(
    service?.inventoryIsLocal === true || service?.source === 'local',
  );
  const [busy, setBusy] = useState<'testing' | 'saving'>();
  const [error, setError] = useState('');
  const [testResult, setTestResult] = useState<Awaited<ReturnType<typeof checkService>>>();

  const hostInput = inputValue(server.remote?.hostname);
  const portInput = inputValue(server.remote?.port);
  const pathInput = inputValue(server.remote?.path);
  const remoteHost = hostInput.trim();
  const hostname =
    /^[\da-f.:]+$/i.test(remoteHost) && remoteHost.split(':').length > 2 ? `[${remoteHost}]` : remoteHost;
  const port = portInput.trim();
  const path = pathInput.trim();
  const loopback = isLoopback(hostname);
  const cloud = kind === 'cloud';
  const serverType = cloud ? provider : SERVER_TYPES.REMOTE;
  const providerTab = CloudProviders[provider];
  const typeLabel = t('workspaceServiceType', 'Service type');
  const cloudLabel = t('workspaceServiceCloudProvider', 'Cloud provider');

  const clearFeedback = () => {
    setError('');
    setTestResult(undefined);
  };

  const setServerParam = (key: string, value: unknown, slice: ServerType = serverType) => {
    setServer((current) => ({...current, [slice]: {...current[slice], [key]: value}}));
    clearFeedback();
  };

  const readService = (): Service | undefined => {
    if (cloud ? !providerTab : !validHost(hostname)) {
      setError(
        cloud
          ? t('workspaceServiceSelectProvider', 'Select a cloud provider.')
          : t('workspaceServiceInvalidHost', 'Enter a hostname or IP address without a protocol, port, or path.'),
      );
      return;
    }
    if (!cloud && (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
      setError(t('workspaceServiceInvalidPort', 'Enter a port between 1 and 65535.'));
      return;
    }
    if (!cloud && (!/^\/(?!\/)[^\s?#\\]*$/.test(path) || /%(?![\da-f]{2})/i.test(path))) {
      setError(t('workspaceServiceInvalidPath', 'Enter a path starting with /, without a query or fragment.'));
      return;
    }

    const serverDraft = structuredClone(server);
    if (!cloud) {
      serverDraft.remote = {...server.remote, hostname, port: Number(port), path};
    }
    const draft = createService({
      name:
        name.trim() ||
        (cloud ? (providerNames[provider] ?? provider) : serviceAddress({server: serverDraft, serverType})),
      server: serverDraft,
      serverType,
      source: cloud ? 'cloud' : 'manual',
    });
    draft.inventoryIsLocal = !cloud && loopback && inventoryIsLocal;
    if (service?.source === 'local' && draft.inventoryIsLocal && serviceIdentity(draft) === serviceIdentity(service)) {
      draft.source = 'local';
    }
    return service ? {...draft, id: service.id, capabilities: service.capabilities, devices: service.devices} : draft;
  };

  const save = async () => {
    if (busy) {
      return;
    }
    setError('');
    const draft = readService();
    if (!draft) {
      return;
    }
    const identity = serviceIdentity(draft);
    if (services.some((existing) => existing.id !== service?.id && serviceIdentity(existing) === identity)) {
      setError(t('workspaceServiceDuplicate', 'A service with this connection is already saved.'));
      return;
    }
    setBusy('saving');
    try {
      await onSave(draft);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('workspaceServiceSaveFailed', 'Could not save the service.'));
    } finally {
      setBusy(undefined);
    }
  };

  const testConnection = async () => {
    if (busy) {
      return;
    }
    clearFeedback();
    const draft = readService();
    if (!draft) {
      return;
    }
    setBusy('testing');
    try {
      setTestResult(await checkService(draft));
    } catch {
      setError(t('workspaceServiceTestFailed', 'Could not test the connection.'));
    } finally {
      setBusy(undefined);
    }
  };

  const title = service ? t('workspaceEditService', 'Edit Service') : t('workspaceAddService', 'Add Service');

  return (
    <Modal
      open
      centered
      width={560}
      className={styles.modal}
      mask={{closable: false}}
      keyboard={!busy}
      closable={!busy}
      onCancel={onClose}
      title={
        <div className={styles.heading}>
          <div>{title}</div>
          <Typography.Text type="secondary">
            {t('workspaceServiceFormDescription', 'Configure an Appium endpoint or connect through a cloud provider.')}
          </Typography.Text>
        </div>
      }
      footer={
        <div className={styles.footer}>
          <Button loading={busy === 'testing'} disabled={!!busy} onClick={() => void testConnection()}>
            {t('workspaceTestConnection', 'Test Connection')}
          </Button>
          <div className={styles.footerActions}>
            <Button disabled={!!busy} onClick={onClose}>
              {t('Cancel', 'Cancel')}
            </Button>
            <Button type="primary" loading={busy === 'saving'} disabled={!!busy} onClick={() => void save()}>
              {t('workspaceSaveService', 'Save Service')}
            </Button>
          </div>
        </div>
      }
    >
      <div className={styles.form}>
        <fieldset disabled={!!busy} className={styles.fields}>
          <div className={styles.field}>
            <span id={`${id}-type`} className={styles.label}>
              {typeLabel}
            </span>
            <Radio.Group
              aria-labelledby={`${id}-type`}
              optionType="button"
              value={kind}
              onChange={(event) => {
                setKind(event.target.value);
                clearFeedback();
              }}
              options={[
                {value: 'appium', label: t('Appium Server', 'Appium Server')},
                {value: 'cloud', label: cloudLabel},
              ]}
            />
          </div>
          {cloud && (
            <div className={styles.field}>
              <label className={styles.label} htmlFor={`${id}-provider`}>
                {cloudLabel}
              </label>
              <Select<ServerType>
                id={`${id}-provider`}
                disabled={!!busy}
                options={providerOptions}
                showSearch={{optionFilterProp: 'label'}}
                value={provider}
                onChange={(value) => {
                  setProvider(value);
                  clearFeedback();
                }}
              />
            </div>
          )}
          <label className={styles.field}>
            <span className={styles.label}>{t('workspaceServiceOptionalName', 'Service name (optional)')}</span>
            <Input
              value={name}
              placeholder={cloud ? providerNames[provider] : hostname ? `${hostname}:${port}` : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setError('');
              }}
            />
          </label>
          {cloud ? (
            <div className={styles.providerFields}>
              {providerTab?.tab({server: {...server, [provider]: server[serverType] ?? {}}, setServerParam})}
            </div>
          ) : (
            <>
              <div className={styles.endpoint}>
                <label className={styles.field}>
                  <span className={styles.label}>{t('Remote Host', 'Remote Host')}</span>
                  <Input value={hostInput} onChange={(event) => setServerParam('hostname', event.target.value)} />
                </label>
                <label className={styles.field}>
                  <span className={styles.label}>{t('Remote Port', 'Remote Port')}</span>
                  <Input
                    inputMode="numeric"
                    value={portInput}
                    onChange={(event) => setServerParam('port', event.target.value)}
                  />
                </label>
                <label className={styles.field}>
                  <span className={styles.label}>{t('Remote Path', 'Remote Path')}</span>
                  <Input value={pathInput} onChange={(event) => setServerParam('path', event.target.value)} />
                </label>
                <Checkbox
                  className={styles.ssl}
                  checked={!!server.remote?.ssl}
                  onChange={(event) => setServerParam('ssl', event.target.checked)}
                >
                  {t('workspaceServiceEnableSsl', 'Enable SSL')}
                </Checkbox>
              </div>
              <Typography.Text type="secondary">
                {t('workspaceServicePathHelp', 'The path is usually /. Older servers may use /wd/hub.')}
              </Typography.Text>
              <Checkbox
                checked={loopback && inventoryIsLocal}
                disabled={!loopback || !!busy}
                onChange={(event) => setInventoryIsLocal(event.target.checked)}
              >
                {t('workspaceServiceLocalInventory', 'Use devices detected on this computer (loopback hosts only)')}
              </Checkbox>
            </>
          )}
          <AdvancedServerParams server={server} serverType={serverType} setServerParam={setServerParam} />
        </fieldset>
        {error && <Alert type="error" showIcon title={error} />}
        {testResult && <ConnectionResult result={testResult} />}
      </div>
    </Modal>
  );
};

const ConnectionResult = ({result}: {result: Awaited<ReturnType<typeof checkService>>}) => {
  const {t} = useTranslation();
  switch (result.state) {
    case 'online':
      return (
        <Alert type="success" showIcon title={t('workspaceServiceReachable', 'Connected to the Appium service.')} />
      );
    case 'auth':
      return (
        <Alert
          type="warning"
          showIcon
          title={t('workspaceServiceAuthRequired', 'Authentication is required. Check the service credentials.')}
        />
      );
    case 'not-ready':
      return (
        <Alert
          type="warning"
          showIcon
          title={t('workspaceServiceNotReady', 'Appium is reachable but not ready to start a session.')}
        />
      );
    case 'unknown':
      return (
        <Alert
          type="warning"
          showIcon
          title={t('workspaceServiceConnectionUnknown', 'Could not verify the Appium connection.')}
        />
      );
    default:
      return (
        <Alert type="error" showIcon title={t('workspaceServiceUnreachable', 'Could not reach the Appium service.')} />
      );
  }
};

export default ServiceForm;
