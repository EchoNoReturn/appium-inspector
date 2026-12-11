import {IconBrandAndroid, IconCommand, IconInfoCircle, IconRefresh, IconServer} from '@tabler/icons-react';
import {Alert, Button, Modal, Space, Spin, Typography} from 'antd';
import {useEffect, useState} from 'react';
import {useTranslation} from 'react-i18next';

import {openLink} from '../../../polyfills.js';
import AppiumSetupModal from './AppiumSetupModal.js';
import {getDeviceTools} from './device-tools.js';

import styles from './ServiceWorkspace.module.css';

const PLATFORM_TOOLS = 'https://developer.android.com/tools/releases/platform-tools';
const XCODE_SETUP = 'https://developer.apple.com/xcode/';

export default function DeviceTools() {
  const {t} = useTranslation();
  const tools = getDeviceTools();
  const [toolchain, setToolchain] = useState<Awaited<ReturnType<NonNullable<typeof tools>['discoverToolchain']>>>();
  const [pending, setPending] = useState('');
  const [error, setError] = useState('');
  const [confirmInstall, setConfirmInstall] = useState(false);
  const [showAppiumSetup, setShowAppiumSetup] = useState(false);

  const run = async (operation: string, action: () => ReturnType<NonNullable<typeof tools>['discoverToolchain']>) => {
    setPending(operation);
    setError('');
    try {
      setToolchain(await action());
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setPending('');
    }
  };

  useEffect(() => {
    if (tools) {
      void run('detect', () => tools.discoverToolchain());
    }
  }, [tools]);

  if (!tools) {
    return <Alert title={t('serviceToolDesktopOnly', 'Device tools are available in the macOS desktop app.')} />;
  }

  const entries = [
    {
      key: 'appium' as const,
      title: 'Appium',
      missing: t('serviceAppiumMissing', 'Appium CLI was not found'),
      found: t('serviceAppiumFound', 'Appium is installed'),
      unavailable: t('serviceAppiumUnavailable', 'Appium CLI was found but could not run'),
      description: t(
        'serviceAppiumInstallStatus',
        'Local CLI installation. Check whether a server is running in Services.',
      ),
      icon: <IconServer size={22} />,
      action: <Button onClick={() => setShowAppiumSetup(true)}>{t('serviceAppiumSetup')}</Button>,
    },
    {
      key: 'adb' as const,
      title: 'Android · ADB',
      missing: t('serviceAdbMissing', 'ADB was not found'),
      found: t('serviceAdbFound', 'ADB found'),
      browse: t('serviceManualTool', 'Configure manually'),
      icon: <IconBrandAndroid size={22} />,
      action: (
        <Button type="primary" disabled={!!pending} onClick={() => setConfirmInstall(true)}>
          {t('serviceInstallAdb', 'Install ADB')}
        </Button>
      ),
    },
    {
      key: 'xcode' as const,
      title: t('serviceXcodeTools', 'iOS · Xcode device tools'),
      missing: t('serviceXcodeMissing', 'Xcode device tools were not found'),
      found: t('serviceXcodeFound', 'Xcode found'),
      browse: t('serviceChooseXcode', 'Choose Xcode'),
      icon: <IconCommand size={22} />,
      action: <Button onClick={() => openLink(XCODE_SETUP)}>{t('serviceInstallGuide', 'Installation guide')}</Button>,
    },
  ];

  return (
    <>
      <div className={styles.toolbar}>
        <h1>{t('serviceToolsThisMac', 'Tools on this Mac')}</h1>
        <Button
          icon={<IconRefresh size={17} />}
          loading={pending === 'detect'}
          disabled={!!pending && pending !== 'detect'}
          onClick={() => run('detect', () => tools.discoverToolchain())}
        >
          {t('serviceDetectTools', 'Detect again')}
        </Button>
      </div>
      {error && <Alert className={styles.notice} type="error" showIcon title={error} />}
      <Spin spinning={!toolchain && pending === 'detect'}>
        {entries.map(({key, title, missing, found, unavailable, description, browse, icon, action}) => {
          const tool = toolchain?.[key];
          return (
            <section key={key} className={styles.toolCard}>
              <span className={styles.serviceIcon}>{icon}</span>
              <div className={styles.toolBody}>
                <h2>{title}</h2>
                <div className={tool && !tool.error ? styles.online : styles.muted}>
                  {tool ? (tool.error ? (unavailable ?? missing) : found) : missing}
                </div>
                {tool && (
                  <>
                    <code className={styles.address}>{tool.path}</code>
                    <div className={styles.muted}>{[tool.version, tool.source].filter(Boolean).join(' · ')}</div>
                  </>
                )}
                {tool?.error && <Typography.Text type="danger">{tool.error}</Typography.Text>}
                {description && <div className={styles.muted}>{description}</div>}
              </div>
              <Space wrap>
                {key !== 'appium' && (
                  <Button
                    loading={pending === key}
                    disabled={!!pending && pending !== key}
                    onClick={() => run(key, () => tools.chooseDeviceTool(key))}
                  >
                    {browse}
                  </Button>
                )}
                {action}
              </Space>
            </section>
          );
        })}
      </Spin>
      <Alert
        className={styles.notice}
        type="info"
        icon={<IconInfoCircle size={19} />}
        showIcon
        title={t(
          'serviceToolRequirements',
          'Discovering a device and creating an Appium session have different prerequisites.',
        )}
        description={t(
          'serviceToolRequirementsDetail',
          'If a session fails, check the Appium driver, Android SDK, or iOS signing and device authorization.',
        )}
      />
      {showAppiumSetup && <AppiumSetupModal onClose={() => setShowAppiumSetup(false)} />}
      <Modal
        centered
        open={confirmInstall}
        title={t('serviceInstallAdb', 'Install ADB')}
        confirmLoading={pending === 'install'}
        closable={pending !== 'install'}
        mask={{closable: pending !== 'install'}}
        keyboard={pending !== 'install'}
        cancelButtonProps={{disabled: pending === 'install'}}
        cancelText={t('Cancel')}
        okText={t('serviceAcceptInstall', 'Agree and install')}
        onCancel={() => setConfirmInstall(false)}
        onOk={async () => {
          if (await run('install', () => tools.installAdb())) {
            setConfirmInstall(false);
          }
        }}
      >
        <p>
          {t(
            'serviceAdbInstallDetail',
            'Download Google Android SDK Platform-Tools into the app-managed user tools directory. This keeps your existing Android SDK intact.',
          )}
        </p>
        <Button type="link" onClick={() => openLink(PLATFORM_TOOLS)}>
          {t('serviceAdbTerms', 'View Google license terms')}
        </Button>
        {pending === 'install' && (
          <Alert type="info" showIcon title={t('serviceAdbInstalling', 'Downloading, verifying and installing ADB…')} />
        )}
        {error && <Alert type="error" showIcon title={error} />}
      </Modal>
    </>
  );
}
