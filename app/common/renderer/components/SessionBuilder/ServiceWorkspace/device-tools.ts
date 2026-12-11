export interface LocalDevice {
  id: string;
  name: string;
  platform: 'Android' | 'iOS';
  kind: 'physical' | 'simulator';
  status: 'online' | 'offline' | 'unauthorized' | 'unknown';
  avd?: string;
  platformVersion?: string;
}

export interface DeviceInventory {
  devices: LocalDevice[];
  checkedPlatforms: LocalDevice['platform'][];
  errors: string[];
}

interface InstalledTool {
  path: string;
  version?: string;
  source: string;
  error?: string;
}

interface Toolchain {
  appium: InstalledTool | null;
  adb: InstalledTool | null;
  xcode: InstalledTool | null;
}

interface DeviceToolsApi {
  discoverToolchain(): Promise<Toolchain>;
  listLocalDevices(): Promise<DeviceInventory>;
  chooseDeviceTool(kind: 'adb' | 'xcode'): Promise<Toolchain>;
  installAdb(): Promise<Toolchain>;
  deviceToolsSupported?: boolean;
}

export function getDeviceTools(): DeviceToolsApi | undefined {
  const tools = (window as Window & {electronIPC?: DeviceToolsApi}).electronIPC;
  return tools?.discoverToolchain && tools.deviceToolsSupported !== false ? tools : undefined;
}
