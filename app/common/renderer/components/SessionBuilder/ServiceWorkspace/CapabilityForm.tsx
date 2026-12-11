import {Alert, Button, Collapse, Input, Modal, Popconfirm, Radio, Select, Typography} from 'antd';
import {useId, useRef, useState} from 'react';
import {useTranslation} from 'react-i18next';

import {CAPABILITY_TEMPLATES} from '../../../constants/capability-templates.js';
import {CAPABILITY_TYPES} from '../../../constants/session-builder.js';
import type {Service} from '../../../lib/services/index.js';
import type {CapabilityEntry} from '../../../types/capabilities.js';
import {getRandomId} from '../../../utils/other.js';

import styles from './Forms.module.css';

type LocalDevice = {
  id: string;
  name: string;
  platform: string;
  kind?: string;
  status?: string;
  avd?: string;
  platformVersion?: string;
};
type Capability = Service['capabilities'][number];
type Props = {
  service: Service;
  capability?: Capability;
  devices: LocalDevice[];
  onSave: (capability: Capability, connect: boolean) => Promise<void>;
  onDelete: (capabilityId: string) => Promise<void>;
  onClose: () => void;
};

const templates = {Android: 'UiAutomator2', iOS: 'XCUITest'} as const;
const defaultAndroidCaps = CAPABILITY_TEMPLATES.find(({id}) => id === 'android-uiautomator2-basic')?.caps ?? {};
type Platform = keyof typeof templates;
type AppMode = 'current' | 'installed' | 'file';
type Caps = Record<string, unknown>;
const installedAppKeys = ['appPackage', 'appActivity', 'bundleId'];
const jsonTypes = new Set<CapabilityEntry['type']>([
  CAPABILITY_TYPES.OBJECT,
  CAPABILITY_TYPES.NUM,
  CAPABILITY_TYPES.BOOL,
]);

function readValue(cap: CapabilityEntry) {
  if (typeof cap.value === 'string' && jsonTypes.has(cap.type)) {
    try {
      return JSON.parse(cap.value) as unknown;
    } catch {
      return cap.value;
    }
  }
  return cap.value;
}

function appiumOptions(caps: Caps): Caps | undefined {
  const options = caps['appium:options'];
  return options && typeof options === 'object' && !Array.isArray(options) ? (options as Caps) : undefined;
}

function getString(caps: Caps, key: string) {
  const options = appiumOptions(caps);
  const prefixed = `appium:${key}`;
  const value = options?.[key] ?? options?.[prefixed] ?? (Object.hasOwn(caps, prefixed) ? caps[prefixed] : caps[key]);
  return typeof value === 'string' ? value : '';
}

function setAppiumCap(caps: Caps, key: string, value?: string) {
  const prefixed = `appium:${key}`;
  const options = appiumOptions(caps);
  const optionKey = options && (Object.hasOwn(options, key) ? key : Object.hasOwn(options, prefixed) ? prefixed : '');
  const name = Object.hasOwn(caps, key) && !Object.hasOwn(caps, prefixed) ? key : prefixed;
  delete caps[key];
  delete caps[prefixed];
  if (options && optionKey) {
    const next = {...options};
    delete next[key];
    delete next[prefixed];
    if (value) {
      next[optionKey] = value;
    }
    caps['appium:options'] = next;
    return;
  }
  if (value !== undefined && value !== '') {
    caps[name] = value;
  }
}

function parseCaps(json: string): Caps | undefined {
  try {
    const value: unknown = JSON.parse(json);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Caps;
    }
  } catch {
    // The editor can contain incomplete JSON while the user types.
  }
  return undefined;
}

function makeEntries(original: CapabilityEntry[], caps: Caps): CapabilityEntry[] {
  const lastIndex = new Map(original.flatMap(({name, enabled}, index) => (enabled ? [[name, index]] : [])));
  const remaining = new Map(Object.entries(caps));
  const result = original.flatMap((cap, index) => {
    const {name} = cap;
    if (!name || !cap.enabled) {
      return [cap];
    }
    if (!remaining.has(name)) {
      return [];
    }
    if (lastIndex.get(name) !== index) {
      return [cap];
    }
    const value = remaining.get(name);
    remaining.delete(name);
    if (JSON.stringify(value) === JSON.stringify(readValue(cap))) {
      return [cap];
    }
    return [{...cap, value, type: capabilityType(value)}];
  });
  return result.concat(
    Array.from(remaining, ([name, value]) => ({
      id: getRandomId(),
      name,
      enabled: true,
      value,
      type: capabilityType(value),
    })),
  );
}

function capabilityType(value: unknown): CapabilityEntry['type'] {
  switch (typeof value) {
    case 'string':
      return CAPABILITY_TYPES.TEXT;
    case 'number':
      return CAPABILITY_TYPES.NUM;
    case 'boolean':
      return CAPABILITY_TYPES.BOOL;
    default:
      return CAPABILITY_TYPES.OBJECT;
  }
}

const CapabilityForm = ({service, capability, devices, onSave, onDelete, onClose}: Props) => {
  const {t} = useTranslation();
  const id = useId();
  const capabilityId = useRef(capability?.id);
  const [name, setName] = useState(capability?.name ?? '');
  const [json, setJson] = useState(() => {
    const initial = capability
      ? Object.fromEntries(
          capability.caps.flatMap((cap) => (cap.enabled && cap.name ? [[cap.name, readValue(cap)]] : [])),
        )
      : defaultAndroidCaps;
    return JSON.stringify(initial, null, 2);
  });
  const [lastValidCaps, setLastValidCaps] = useState(() => parseCaps(json) ?? {});
  const [appModeOverride, setAppModeOverride] = useState<AppMode>();
  const [manualDevice, setManualDevice] = useState(false);
  const [saving, setSaving] = useState<'only' | 'connect' | 'delete'>();
  const [error, setError] = useState('');

  const validCaps = parseCaps(json);
  const caps = validCaps ?? lastValidCaps;
  const rawPlatform = typeof caps.platformName === 'string' ? caps.platformName.toLowerCase() : '';
  const platform = rawPlatform === 'ios' ? 'iOS' : rawPlatform === 'android' ? 'Android' : undefined;
  const cloud = service.source === 'cloud';
  const showInventory = !cloud && (service.inventoryIsLocal || Boolean(service.devices.length));
  const deviceId = getString(caps, 'udid');
  const avd = getString(caps, 'avd');
  const app = getString(caps, 'app');
  const installedApp = getString(caps, platform === 'iOS' ? 'bundleId' : 'appPackage');
  const appMode = appModeOverride ?? (app ? 'file' : installedApp ? 'installed' : 'current');
  const deviceOptions = Array.from(
    new Map(
      [
        ...devices,
        ...service.devices
          .map(({id, name, platform}) => ({id, name, platform, status: 'unknown'}) as LocalDevice)
          .filter((device) => !devices.some(({id}) => id === device.id)),
      ]
        .filter((device) => device.id?.trim() && device.platform.toLowerCase() === rawPlatform)
        .map((device) => [device.id, device]),
    ).values(),
  );
  const selectedDevice = deviceOptions.find(
    (device) => device.id === deviceId || (!deviceId && avd && device.avd === avd),
  );
  const manualSelection = manualDevice || (!selectedDevice && Boolean(deviceId || avd));
  const deviceValue = manualSelection ? 'manual' : selectedDevice ? `device:${selectedDevice.id}` : 'automatic';

  const updateCaps = (edit: (draft: Caps) => void) => {
    const draft = {...caps};
    edit(draft);
    setJson(JSON.stringify(draft, null, 2));
    setLastValidCaps(draft);
    setError('');
  };

  const choosePlatform = (value: Platform) => {
    setManualDevice(false);
    updateCaps((draft) => {
      draft.platformName = value;
      setAppiumCap(draft, 'automationName', templates[value]);
      if (!cloud && platform && platform !== value) {
        setAppiumCap(draft, 'udid');
        setAppiumCap(draft, 'avd');
        for (const key of installedAppKeys) {
          setAppiumCap(draft, key);
        }
        setAppiumCap(draft, 'app');
      }
    });
    if (!cloud && platform && platform !== value) {
      setAppModeOverride(undefined);
    }
  };

  const chooseDevice = (value: string) => {
    setManualDevice(value === 'manual');
    if (value !== 'manual') {
      const device = deviceOptions.find(({id: optionId}) => `device:${optionId}` === value);
      updateCaps((draft) => {
        setAppiumCap(draft, 'udid', device?.avd ? undefined : device?.id);
        setAppiumCap(draft, 'avd', device?.avd);
      });
    }
  };

  const chooseAppMode = (mode: AppMode) => {
    setAppModeOverride(mode);
    updateCaps((draft) => {
      if (mode !== 'file') {
        setAppiumCap(draft, 'app');
      }
      if (mode !== 'installed') {
        for (const key of installedAppKeys) {
          setAppiumCap(draft, key);
        }
      }
    });
  };

  const save = async (connect: boolean) => {
    if (saving) {
      return;
    }
    const capabilityName = name.trim();
    if (!validCaps || Object.keys(validCaps).some((key) => !key.trim())) {
      setError(t('workspaceCapabilityInvalidJson', 'Enter a JSON object with non-empty capability names.'));
      return;
    }
    if (!capabilityName && !cloud) {
      setError(t('workspaceCapabilityNameRequired', 'Enter a capability name.'));
      return;
    }
    if (appModeOverride === 'file' && !app.trim()) {
      setError(t('workspaceCapabilityFileRequired', 'Enter an app file path or URL.'));
      return;
    }
    if (appModeOverride === 'installed' && !installedApp.trim()) {
      setError(t('workspaceCapabilityInstalledAppRequired', 'Enter the installed app identifier.'));
      return;
    }
    if (showInventory && manualDevice && !deviceId.trim() && !avd) {
      setError(t('workspaceCapabilityDeviceRequired', 'Enter a device ID, or select automatic device selection.'));
      return;
    }

    setError('');
    setSaving(connect ? 'connect' : 'only');
    capabilityId.current ||= getRandomId();
    try {
      await onSave(
        {
          id: capabilityId.current,
          name: capabilityName || getString(validCaps, 'deviceName').trim() || platform || service.name,
          caps: makeEntries(capability?.caps ?? [], validCaps),
        },
        connect,
      );
    } catch {
      setError(t('workspaceCapabilitySaveFailed', 'Could not save the capability.'));
    } finally {
      setSaving(undefined);
    }
  };

  const modalTitle = capability
    ? t('workspaceEditCapability', 'Edit Capability')
    : t('workspaceNewCapability', 'New Capability');
  const templateLabel = t('workspaceCapabilityPlatformTemplate', 'Platform template');
  const targetLabel = t('workspaceCapabilityAppTarget', 'App target');
  const jsonLabel = t('workspaceCapabilityAdvancedJson', 'Advanced capabilities / JSON');
  const installedLabel =
    platform === 'iOS' ? t('workspaceCapabilityBundleId', 'Bundle ID') : t('workspaceCapabilityPackage', 'App package');
  const inventoryPlaceholder = service.inventoryIsLocal
    ? t('workspaceCapabilityDetectedDevice', 'Select a device detected on this computer')
    : t('workspaceCapabilityPreviousDevice', 'Select a previously used device');

  const deleteCapability = async () => {
    if (!capability || saving) {
      return;
    }
    setError('');
    setSaving('delete');
    try {
      await onDelete(capability.id);
    } catch {
      setError(t('workspaceCapabilityDeleteFailed', 'Could not delete the capability configuration.'));
    } finally {
      setSaving(undefined);
    }
  };

  return (
    <Modal
      open
      centered
      width={640}
      className={styles.modal}
      mask={{closable: false}}
      keyboard={!saving}
      closable={!saving}
      onCancel={onClose}
      title={
        <div className={styles.heading}>
          <div>{modalTitle}</div>
          <Typography.Text className={styles.description} type="secondary">
            {t('workspaceCapabilityService', 'Service: {{name}}', {name: service.name})}
          </Typography.Text>
        </div>
      }
      footer={
        <div className={styles.footer}>
          {capability ? (
            <Popconfirm
              title={t('workspaceCapabilityDeleteConfirm', 'Delete “{{name}}”?', {name: capability.name})}
              description={t(
                'workspaceCapabilityDeleteDetail',
                'Recent device entries using this configuration will also be removed.',
              )}
              okText={t('Delete', 'Delete')}
              cancelText={t('Cancel', 'Cancel')}
              okButtonProps={{danger: true}}
              onConfirm={deleteCapability}
            >
              <Button danger loading={saving === 'delete'} disabled={!!saving}>
                {t('workspaceCapabilityDelete', 'Delete capability')}
              </Button>
            </Popconfirm>
          ) : (
            <Button onClick={onClose} disabled={!!saving}>
              {t('Cancel', 'Cancel')}
            </Button>
          )}
          <div className={styles.footerActions}>
            <Button loading={saving === 'only'} disabled={!!saving} onClick={() => void save(false)}>
              {t('workspaceCapabilitySaveOnly', 'Save Only')}
            </Button>
            <Button type="primary" loading={saving === 'connect'} disabled={!!saving} onClick={() => void save(true)}>
              {t('workspaceCapabilitySaveConnect', 'Save and Connect')}
            </Button>
          </div>
        </div>
      }
    >
      <div className={styles.form}>
        <fieldset disabled={!!saving || !validCaps} className={styles.fields}>
          <div className={styles.field}>
            <span id={`${id}-platform`} className={styles.label}>
              {templateLabel}
            </span>
            <Radio.Group
              aria-labelledby={`${id}-platform`}
              value={platform}
              optionType="button"
              onChange={(event) => choosePlatform(event.target.value)}
              options={Object.entries(templates).map(([value, driver]) => ({value, label: `${value} · ${driver}`}))}
            />
          </div>
          <label className={styles.field}>
            <span className={styles.label}>
              {cloud
                ? t('workspaceCapabilityOptionalName', 'Capability name (optional)')
                : t('workspaceCapabilityName', 'Capability name')}
            </span>
            <Input
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError('');
              }}
            />
          </label>
          {showInventory && (
            <div className={styles.field}>
              <label className={styles.label} htmlFor={`${id}-device`}>
                {t('workspaceCapabilityDevice', 'Device')}
              </label>
              <Select
                id={`${id}-device`}
                showSearch={{optionFilterProp: 'searchText'}}
                optionLabelProp="selectedLabel"
                placeholder={inventoryPlaceholder}
                value={deviceValue}
                onChange={chooseDevice}
                disabled={!!saving || !validCaps}
                options={[
                  {
                    value: 'automatic',
                    searchText: inventoryPlaceholder,
                    selectedLabel: inventoryPlaceholder,
                    label: t('workspaceCapabilityDeviceAutomatic', 'Automatic device selection'),
                  },
                  ...deviceOptions.map((device) => {
                    const kind =
                      device.kind === 'emulator' || (platform === 'Android' && device.kind === 'simulator')
                        ? t('workspaceCapabilityEmulator', 'Emulator')
                        : device.kind === 'simulator'
                          ? t('workspaceCapabilitySimulator', 'Simulator')
                          : t('workspaceCapabilityPhysicalDevice', 'Physical device');
                    const status =
                      device.status === 'online'
                        ? t('workspaceCapabilityDeviceOnline', 'Online')
                        : device.kind === 'simulator' && platform === 'iOS' && device.status === 'offline'
                          ? t('workspaceCapabilitySimulatorShutdown', 'Shut down · can be started')
                          : device.status === 'offline'
                            ? t('workspaceCapabilityDeviceOffline', 'Offline')
                            : device.status === 'unauthorized'
                              ? t('serviceDeviceUnauthorized', 'Unauthorized')
                              : t('serviceDeviceUnknown', 'Status unknown');
                    const displayName = device.name || device.id;
                    return {
                      value: `device:${device.id}`,
                      selectedLabel: displayName,
                      searchText: `${displayName} ${device.id} ${kind} ${device.platformVersion ?? ''}`,
                      label: (
                        <div className={styles.deviceRow}>
                          <Typography.Text strong className={styles.deviceName}>
                            {displayName}
                          </Typography.Text>
                          <Typography.Text type="secondary" className={styles.deviceDetail}>
                            {[device.id, kind, device.platformVersion].filter(Boolean).join(' · ')}
                          </Typography.Text>
                          <Typography.Text type={device.status === 'online' ? 'success' : 'secondary'}>
                            {status}
                          </Typography.Text>
                        </div>
                      ),
                    };
                  }),
                  {
                    value: 'manual',
                    label: t('workspaceCapabilityEnterDeviceId', 'Enter device ID manually'),
                    selectedLabel: t('workspaceCapabilityEnterDeviceId', 'Enter device ID manually'),
                    searchText: t('workspaceCapabilityEnterDeviceId', 'Enter device ID manually'),
                  },
                ]}
              />
            </div>
          )}
          {cloud ? (
            <label className={styles.field}>
              <span className={styles.label}>{t('workspaceCapabilityDeviceModel', 'Device model (optional)')}</span>
              <Input
                value={getString(caps, 'deviceName')}
                onChange={(event) => updateCaps((draft) => setAppiumCap(draft, 'deviceName', event.target.value))}
              />
              <Typography.Text type="secondary">
                {t(
                  'workspaceCapabilityCloudDeviceHelp',
                  'Use Advanced capabilities / JSON to set provider-specific device criteria.',
                )}
              </Typography.Text>
            </label>
          ) : (
            (!showInventory || manualSelection) && (
              <label className={styles.field}>
                <span className={styles.label}>{t('workspaceCapabilityDeviceId', 'Device ID')}</span>
                <Input
                  value={deviceId}
                  placeholder={
                    avd || t('workspaceCapabilityDeviceIdPlaceholder', 'Enter an Android serial or iOS UDID')
                  }
                  onChange={(event) =>
                    updateCaps((draft) => {
                      setAppiumCap(draft, 'udid', event.target.value);
                      setAppiumCap(draft, 'avd');
                    })
                  }
                />
              </label>
            )
          )}
          <div className={styles.field}>
            <span id={`${id}-target`} className={styles.label}>
              {targetLabel}
            </span>
            <Radio.Group
              aria-labelledby={`${id}-target`}
              value={appMode}
              optionType="button"
              onChange={(event) => chooseAppMode(event.target.value)}
              options={[
                {value: 'current', label: t('workspaceCapabilityCurrentApp', 'Use current app')},
                {value: 'installed', label: t('workspaceCapabilityInstalledApp', 'Installed app')},
                {value: 'file', label: t('workspaceCapabilityAppFile', 'App file')},
              ]}
            />
          </div>
          {appMode === 'file' && (
            <label className={styles.field}>
              <span className={styles.label}>{t('workspaceCapabilityFilePath', 'App file path or URL')}</span>
              <Input
                value={app}
                onChange={(event) => updateCaps((draft) => setAppiumCap(draft, 'app', event.target.value))}
              />
            </label>
          )}
          {appMode === 'installed' && (
            <>
              <label className={styles.field}>
                <span className={styles.label}>{installedLabel}</span>
                <Input
                  value={installedApp}
                  onChange={(event) =>
                    updateCaps((draft) =>
                      setAppiumCap(draft, platform === 'iOS' ? 'bundleId' : 'appPackage', event.target.value),
                    )
                  }
                />
              </label>
              {platform !== 'iOS' && (
                <label className={styles.field}>
                  <span className={styles.label}>{t('workspaceCapabilityActivity', 'App activity (optional)')}</span>
                  <Input
                    value={getString(caps, 'appActivity')}
                    onChange={(event) => updateCaps((draft) => setAppiumCap(draft, 'appActivity', event.target.value))}
                  />
                </label>
              )}
            </>
          )}
        </fieldset>
        <Collapse
          ghost
          size="small"
          items={[
            {
              key: 'json',
              label: jsonLabel,
              children: (
                <Input.TextArea
                  aria-label={jsonLabel}
                  className={styles.json}
                  spellCheck={false}
                  disabled={!!saving}
                  status={validCaps ? undefined : 'error'}
                  autoSize={{minRows: 5, maxRows: 12}}
                  value={json}
                  onChange={(event) => {
                    const draft = parseCaps(event.target.value);
                    setJson(event.target.value);
                    setAppModeOverride(undefined);
                    setManualDevice(false);
                    setError('');
                    if (draft) {
                      setLastValidCaps(draft);
                    }
                  }}
                />
              ),
            },
          ]}
        />
        {error && <Alert type="error" showIcon title={error} />}
      </div>
    </Modal>
  );
};

export default CapabilityForm;
