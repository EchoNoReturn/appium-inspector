import {ipcRenderer} from 'electron';

window.electronIPC = {
  hasSetting: async (key) => await ipcRenderer.invoke('settings:has', key),
  setSetting: async (key, val) => await ipcRenderer.invoke('settings:set', key, val),
  getSetting: async (key) => await ipcRenderer.invoke('settings:get', key),
  openLink: (link) => ipcRenderer.send('electron:openLink', link),
  setTheme: (theme) => ipcRenderer.send('electron:setTheme', theme),
  updateLanguage: (lngCode) => ipcRenderer.send('electron:updateLanguage', lngCode),
  loadSessionFileIfOpened: async () => await ipcRenderer.invoke('sessionfile:loadIfOpened'),
  deviceToolsSupported: process.platform === 'darwin',
  discoverToolchain: async () => await ipcRenderer.invoke('deviceTools:discover'),
  listLocalDevices: async () => await ipcRenderer.invoke('deviceTools:list'),
  chooseDeviceTool: async (kind) => await ipcRenderer.invoke('deviceTools:choose', kind),
  installAdb: async () => await ipcRenderer.invoke('deviceTools:installAdb'),
  startWebDriver: (options) => ipcRenderer.invoke('webdriver:start', options),
  attachWebDriver: (options) => ipcRenderer.invoke('webdriver:attach', options),
  fetchWebDriverSessionInfo: (options) => ipcRenderer.invoke('webdriver:session-info', options),
  runWebDriverCommand: (id, command, args) => ipcRenderer.invoke('webdriver:command', id, command, args),
};
