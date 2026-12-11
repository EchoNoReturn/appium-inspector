export function parseAdbDevices(output) {
  const lines = output.split(/\r?\n/);
  const header = lines.findIndex((line) => line.trim() === 'List of devices attached');
  if (header < 0) {
    throw new Error('ADB did not return a device list.');
  }
  return lines.slice(header + 1).flatMap((line) => {
    const entry = line.match(/^(\S+)\s+(no permissions|\S+)(.*)$/);
    if (!entry) {
      return [];
    }
    const [, id, state, details] = entry;
    const model = details.match(/\smodel:(\S+)/)?.[1];
    const statuses = {
      device: 'online',
      offline: 'offline',
      unauthorized: 'unauthorized',
      'no permissions': 'unauthorized',
    };
    return [
      {
        id,
        name: model?.replaceAll('_', ' ') || id,
        platform: 'Android',
        kind: /^emulator-\d+$/.test(id) ? 'simulator' : 'physical',
        status: Object.hasOwn(statuses, state) ? statuses[state] : 'unknown',
      },
    ];
  });
}

export function parseSimctlDevices(output) {
  const {devices} = JSON.parse(output);
  if (!devices || typeof devices !== 'object' || Array.isArray(devices)) {
    throw new Error('simctl did not return a device list.');
  }

  return Object.entries(devices).flatMap(([runtime, entries]) => {
    if (!runtime.startsWith('com.apple.CoreSimulator.SimRuntime.iOS-') || !Array.isArray(entries)) {
      return [];
    }
    return entries.flatMap(({udid, name, isAvailable, state}) => {
      if (isAvailable === false || typeof udid !== 'string' || !udid) {
        return [];
      }
      let status = 'unknown';
      if (state === 'Shutdown') {
        status = 'offline';
      } else if (state === 'Booted') {
        status = 'online';
      }
      const platformVersion = runtime.slice('com.apple.CoreSimulator.SimRuntime.iOS-'.length).replaceAll('-', '.');
      return [{id: udid, name: name || udid, platform: 'iOS', kind: 'simulator', status, platformVersion}];
    });
  });
}

export function parseDevicectlDevices(output) {
  const {info, result} = JSON.parse(output);
  if ((info?.outcome && info.outcome !== 'success') || !Array.isArray(result?.devices)) {
    throw new Error('devicectl did not return a device list.');
  }

  return result.devices.flatMap(({properties, hardwareProperties, deviceProperties, connectionProperties}) => {
    const hardware = {...hardwareProperties, ...properties?.hardware};
    const device = {...deviceProperties, ...properties?.state};
    const connection = {...connectionProperties, ...properties?.connection};
    const {udid, platform, reality} = hardware;
    // Some wired devices report a transport and hardware UDID but omit reality until paired.
    const physical = reality === 'physical' || (!reality && ['wired', 'wireless'].includes(connection.transportType));
    if (
      typeof platform !== 'string' ||
      !['ios', 'ipados'].includes(platform.toLowerCase()) ||
      !physical ||
      typeof udid !== 'string' ||
      !udid
    ) {
      return [];
    }

    const connectionState = connection.state ?? connection.tunnelState;
    const developerMode = device.developerModeStatus;
    let status = 'unknown';
    if (
      connection.pairingState === 'unpaired' ||
      connectionState === 'unpaired' ||
      developerMode === 'disabled' ||
      developerMode?.disabled
    ) {
      status = 'unauthorized';
    } else if (connectionState === 'unavailable' || connectionState === 'disconnected') {
      status = 'offline';
    } else if (['connected', 'available'].includes(connectionState) && connection.pairingState === 'paired') {
      status = 'online';
    }
    return [{id: udid, name: device.name || hardware.marketingName || udid, platform: 'iOS', kind: 'physical', status}];
  });
}
