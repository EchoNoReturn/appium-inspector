import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);

export async function runDeviceTool(file, args, options = {}) {
  try {
    const {stdout} = await execFileAsync(file, args, {
      timeout: 12_000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
      ...options,
    });
    return stdout.trim();
  } catch (error) {
    const detail = error.killed ? 'Command timed out' : error.stderr?.trim() || error.message;
    throw new Error(detail.slice(0, 500), {cause: error});
  }
}

export async function adbVersion(path) {
  const output = await runDeviceTool(path, ['version']);
  const version = output.match(/^Version (\S+)/m) ?? output.match(/^Android Debug Bridge version (\S+)/m);
  if (!version || !output.startsWith('Android Debug Bridge version ')) {
    throw new Error('The selected executable did not report an ADB version.');
  }
  return version[1];
}
