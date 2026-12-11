import {constants} from 'node:fs';
import {access, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import {basename, delimiter, isAbsolute, join} from 'node:path';

import {app, BrowserWindow, dialog, ipcMain} from 'electron';

import {installManagedAdb} from './adb-install.js';
import {parseAdbDevices, parseDevicectlDevices, parseSimctlDevices} from './device-tool-parsers.js';
import {adbVersion, runDeviceTool} from './device-tool-process.js';

function toolDirectory() {
  return join(app.getPath('userData'), 'device-tools');
}

function managedAdb() {
  return join(toolDirectory(), 'platform-tools', 'adb');
}

async function selectedPath(kind) {
  try {
    // Keep executable selections separate from the renderer's generic settings IPC.
    return await readFile(join(toolDirectory(), `${kind}-path`), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return null;
    }
    throw error;
  }
}

async function selectPath(kind, path) {
  const directory = toolDirectory();
  await mkdir(directory, {recursive: true, mode: 0o700});
  const temporaryDirectory = await mkdtemp(join(directory, '.selection-'));
  const temporaryPath = join(temporaryDirectory, 'path');
  try {
    await writeFile(temporaryPath, path, {mode: 0o600});
    await rename(temporaryPath, join(directory, `${kind}-path`));
  } finally {
    await rm(temporaryDirectory, {recursive: true, force: true});
  }
}

async function isExecutable(path) {
  try {
    if (!isAbsolute(path)) {
      return false;
    }
    await access(path, constants.X_OK);
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

async function probeAdb(path, source) {
  try {
    if (!(await isExecutable(path))) {
      throw new Error('ADB is missing or is not executable.');
    }
    return {path, source, version: await adbVersion(path)};
  } catch (error) {
    return {path, source, version: '', error: error.message};
  }
}

async function discoverAdb() {
  const selected = await selectedPath('adb');
  if (selected) {
    return await probeAdb(selected, selected === managedAdb() ? 'managed' : 'manual');
  }

  const sdkPaths = [process.env.ANDROID_HOME, process.env.ANDROID_SDK_ROOT, join(homedir(), 'Library/Android/sdk')];
  const pathEntries = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute);
  const candidates = [
    ...sdkPaths.filter((sdk) => sdk && isAbsolute(sdk)).map((sdk) => [join(sdk, 'platform-tools', 'adb'), 'sdk']),
    ...[...pathEntries, '/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'].map((dir) => [
      join(dir, 'adb'),
      'path',
    ]),
    [managedAdb(), 'managed'],
  ];
  const checked = new Set();
  let failure = null;
  for (const [path, source] of candidates) {
    if (checked.has(path) || !(await isExecutable(path))) {
      continue;
    }
    checked.add(path);
    const result = await probeAdb(path, source);
    if (!result.error) {
      return result;
    }
    failure ??= result;
  }
  return failure;
}

function developerDirectory(path) {
  return path.toLowerCase().endsWith('.app') ? join(path, 'Contents', 'Developer') : path;
}

function xcodeEnvironment(path) {
  return {...process.env, DEVELOPER_DIR: path};
}

async function probeXcode(path, source) {
  let version = '';
  try {
    if (!(await isExecutable(join(path, 'usr', 'bin', 'xcodebuild')))) {
      throw new Error('Select a full Xcode installation to use iOS device tools.');
    }
    const env = xcodeEnvironment(path);
    const output = await runDeviceTool('/usr/bin/xcodebuild', ['-version'], {env});
    version = output.match(/^Xcode (.+)$/m)?.[1] ?? '';
    if (!version) {
      throw new Error('Xcode did not report a version.');
    }
    await runDeviceTool('/usr/bin/xcodebuild', ['-checkFirstLaunchStatus'], {env}).catch((error) => {
      throw new Error('Complete the first-launch setup in Xcode before using its device tools.', {cause: error});
    });
    const tools = await Promise.allSettled(
      ['simctl', 'devicectl'].map((tool) => runDeviceTool('/usr/bin/xcrun', ['--find', tool], {env})),
    );
    const error = tools
      .filter((tool) => tool.status === 'rejected')
      .map((tool) => tool.reason.message)
      .join('\n');
    return {path, source, version, ...(error ? {error} : {})};
  } catch (error) {
    return {path, source, version, error: error.message};
  }
}

async function discoverXcode() {
  const selected = await selectedPath('xcode');
  if (selected) {
    return await probeXcode(selected, 'manual');
  }

  const active = await runDeviceTool('/usr/bin/xcode-select', ['-p']).catch(() => null);
  const defaultPath = '/Applications/Xcode.app/Contents/Developer';
  if (active && (await isExecutable(join(active, 'usr', 'bin', 'xcodebuild')))) {
    return await probeXcode(active, 'system');
  }
  if (await isExecutable(join(defaultPath, 'usr', 'bin', 'xcodebuild'))) {
    return await probeXcode(defaultPath, 'system');
  }
  return active ? await probeXcode(active, 'system') : null;
}

async function discoverAppium() {
  // Apps opened from Finder do not inherit the interactive shell's PATH or nvm setup.
  const pathEntries = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute);
  const nvmVersions = join(process.env.NVM_DIR || join(homedir(), '.nvm'), 'versions', 'node');
  const versions = await readdir(nvmVersions).catch(() => []);
  const candidates = new Map([
    ...pathEntries.map((directory) => [directory, 'path']),
    ...['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin']
      .filter((directory) => !pathEntries.includes(directory))
      .map((directory) => [directory, 'path']),
    ...versions
      .filter((version) => /^v\d+\.\d+\.\d+$/.test(version))
      .sort((a, b) => b.localeCompare(a, undefined, {numeric: true}))
      .map((version) => join(nvmVersions, version, 'bin'))
      .filter((directory) => !pathEntries.includes(directory))
      .map((directory) => [directory, 'nvm']),
  ]);
  let failure = null;
  for (const [directory, source] of candidates) {
    const path = join(directory, 'appium');
    if (!(await isExecutable(path))) {
      continue;
    }
    try {
      const output = await runDeviceTool(path, ['--version'], {
        env: {...process.env, PATH: [directory, ...pathEntries, '/usr/bin', '/bin'].join(delimiter)},
      });
      const version = output.match(/^\s*(\d+\.\d+\.\d+(?:[-+][\w.+-]+)?)\s*$/m)?.[1];
      if (!version) {
        throw new Error('Appium did not report a version.');
      }
      return {path, source, version};
    } catch (error) {
      failure ??= {path, source, error: error.message};
    }
  }
  return failure;
}

async function discoverToolchain() {
  const [appium, adb, xcode] = await Promise.all([discoverAppium(), discoverAdb(), discoverXcode()]);
  return {appium, adb, xcode};
}

async function listAndroidDevices(adb) {
  if (!adb || adb.error) {
    throw new Error(adb?.error ?? 'ADB was not found.');
  }
  const env = {...process.env};
  delete env.ADB_SERVER_SOCKET;
  delete env.ANDROID_ADB_SERVER_ADDRESS;
  delete env.ANDROID_ADB_SERVER_PORT;
  const output = await runDeviceTool(adb.path, ['devices', '-l'], {env});
  const devices = parseAdbDevices(output);
  return await Promise.all(
    devices.map(async (device) => {
      if (device.kind !== 'simulator' || device.status !== 'online') {
        return device;
      }
      const output = await runDeviceTool(adb.path, ['-s', device.id, 'emu', 'avd', 'name'], {
        env,
        timeout: 2_000,
      }).catch(() => '');
      const avd = output.match(/^([\w.-]+)\r?\nOK$/)?.[1];
      return avd ? {...device, avd} : device;
    }),
  );
}

async function listPhysicalAppleDevices(env) {
  const directory = await mkdtemp(join(tmpdir(), 'inspector-devicectl-'));
  const outputPath = join(directory, 'devices.json');
  try {
    await runDeviceTool(
      '/usr/bin/xcrun',
      ['devicectl', 'list', 'devices', '--timeout', '8', '--json-output', outputPath],
      {env},
    );
    return parseDevicectlDevices(await readFile(outputPath, 'utf8'));
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
}

async function listAppleSimulators(env) {
  const output = await runDeviceTool('/usr/bin/xcrun', ['simctl', 'list', 'devices', '--json'], {env});
  return parseSimctlDevices(output);
}

async function listLocalDevices() {
  const [adb, xcode] = await Promise.all([discoverAdb(), discoverXcode()]);
  const devices = [];
  const checkedPlatforms = [];
  const errors = [];
  const queries = [{platform: 'Android', tool: 'ADB', query: listAndroidDevices(adb)}];
  if (xcode?.version) {
    const env = xcodeEnvironment(xcode.path);
    queries.push(
      {platform: 'iOS', tool: 'simctl', query: listAppleSimulators(env)},
      {platform: 'iOS', tool: 'devicectl', query: listPhysicalAppleDevices(env)},
    );
  } else {
    errors.push(`iOS: ${xcode?.error ?? 'Xcode was not found.'}`);
  }

  const results = await Promise.allSettled(queries.map(({query}) => query));
  const failedPlatforms = new Set();
  for (const [index, result] of results.entries()) {
    const {platform, tool} = queries[index];
    if (result.status === 'fulfilled') {
      devices.push(...result.value);
      if (!checkedPlatforms.includes(platform)) {
        checkedPlatforms.push(platform);
      }
    } else {
      failedPlatforms.add(platform);
      errors.push(`${platform} (${tool}): ${result.reason.message}`);
    }
  }
  // A partial list is useful, but cannot establish that a missing device is offline.
  return {devices, checkedPlatforms: checkedPlatforms.filter((platform) => !failedPlatforms.has(platform)), errors};
}

async function chosenAdbPath(path) {
  const info = await stat(path);
  if (info.isDirectory()) {
    const sdkAdb = join(path, 'platform-tools', 'adb');
    return (await isExecutable(sdkAdb)) ? sdkAdb : join(path, 'adb');
  }
  if (basename(path) !== 'adb') {
    throw new Error('Select the adb executable, a Platform-Tools directory, or an Android SDK directory.');
  }
  return path;
}

async function chooseDeviceTool(window, kind) {
  if (kind !== 'adb' && kind !== 'xcode') {
    throw new Error('Unknown device tool.');
  }
  const options = {
    title: kind === 'adb' ? 'Select ADB or the Android SDK directory' : 'Select Xcode',
    properties: ['openFile', 'openDirectory'],
  };
  const {
    canceled,
    filePaths: [selected],
  } = await (window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options));
  if (!canceled && selected) {
    const path = kind === 'adb' ? await chosenAdbPath(selected) : developerDirectory(selected);
    const result = kind === 'adb' ? await probeAdb(path, 'manual') : await probeXcode(path, 'manual');
    if (!result.version) {
      throw new Error(result.error);
    }
    await selectPath(kind, path);
  }
  return await discoverToolchain();
}

let installingAdb = false;

async function installAdb() {
  if (installingAdb) {
    throw new Error('An ADB installation is already in progress.');
  }
  installingAdb = true;
  try {
    const directory = toolDirectory();
    const lock = join(directory, '.adb-install.lock');
    await mkdir(directory, {recursive: true, mode: 0o700});
    // The native PID lock also covers other Inspector processes and recovers after an app crash.
    await runDeviceTool('/usr/bin/shlock', ['-p', String(process.pid), '-f', lock]).catch((error) => {
      throw new Error('Unable to lock the ADB installation directory. Another installation may be in progress.', {
        cause: error,
      });
    });
    try {
      const path = await installManagedAdb(directory);
      await selectPath('adb', path);
      return await discoverToolchain();
    } finally {
      await rm(lock, {force: true});
    }
  } finally {
    installingAdb = false;
  }
}

function macOnly(handler) {
  return async (...args) => {
    if (process.platform !== 'darwin') {
      throw new Error('Local device tools are available only in Appium Inspector for macOS.');
    }
    return await handler(...args);
  };
}

export function setupDeviceToolIPC() {
  ipcMain.handle('deviceTools:discover', macOnly(discoverToolchain));
  ipcMain.handle('deviceTools:list', macOnly(listLocalDevices));
  ipcMain.handle(
    'deviceTools:choose',
    macOnly((event, kind) => chooseDeviceTool(BrowserWindow.fromWebContents(event.sender), kind)),
  );
  ipcMain.handle('deviceTools:installAdb', macOnly(installAdb));
}
