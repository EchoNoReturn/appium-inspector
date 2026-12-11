import {App, Button, Modal, Space, Typography} from 'antd';
import {useTranslation} from 'react-i18next';

import {openLink} from '../../../polyfills.js';
import {copyToClipboard} from '../../../utils/other.js';

const QUICKSTART = 'https://appium.io/docs/en/latest/quickstart/';

export default function AppiumSetupModal({onClose}: {onClose: () => void}) {
  const {t} = useTranslation();
  const {message} = App.useApp();
  const prompt = t('serviceAppiumAgentPrompt');

  const copyPrompt = async () => {
    try {
      await copyToClipboard(prompt);
      void message.success(t('serviceAppiumAgentCopied'));
    } catch {
      void message.error(t('serviceAppiumAgentCopyFailed'));
    }
  };

  return (
    <Modal
      centered
      open
      title={t('serviceAppiumSetup')}
      footer={null}
      styles={{body: {maxHeight: 'calc(100dvh - 120px)', overflowY: 'auto'}}}
      onCancel={onClose}
    >
      <Typography.Title level={5}>{t('serviceAppiumManualSetup')}</Typography.Title>
      <ol>
        <li>{t('serviceAppiumCheckNode')}</li>
        <li>
          {t('serviceAppiumInstallStep')}
          <div>
            <Typography.Text code>npm install -g appium</Typography.Text>
          </div>
          <div>
            <Typography.Text code>appium --version</Typography.Text>
          </div>
        </li>
        <li>
          {t('serviceAppiumDriverStep')}
          <div>
            Android: <Typography.Text code>appium driver install uiautomator2</Typography.Text>
          </div>
          <div>
            iOS: <Typography.Text code>appium driver install xcuitest</Typography.Text>
          </div>
        </li>
        <li>
          {t('serviceAppiumStartStep')} <Typography.Text code>appium --address 127.0.0.1 --port 4723</Typography.Text>
        </li>
        <li>
          {t('serviceAppiumVerifyStep')} <Typography.Text code>curl http://127.0.0.1:4723/status</Typography.Text>
        </li>
      </ol>
      <Typography.Paragraph>{t('serviceAppiumRefreshStep')}</Typography.Paragraph>
      <Typography.Title level={5}>{t('serviceAppiumAgentSetup')}</Typography.Title>
      <Typography.Paragraph>{prompt}</Typography.Paragraph>
      <Space wrap>
        <Button type="primary" onClick={copyPrompt}>
          {t('serviceAppiumCopyAgentPrompt')}
        </Button>
        <Button onClick={() => openLink(QUICKSTART)}>{t('serviceInstallGuide', 'Installation guide')}</Button>
      </Space>
    </Modal>
  );
}
