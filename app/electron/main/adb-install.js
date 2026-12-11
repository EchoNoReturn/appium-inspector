import {createHash} from 'node:crypto';
import {mkdtemp, rename, rm, symlink, writeFile} from 'node:fs/promises';
import {basename, join} from 'node:path';

import {DOMParser} from '@xmldom/xmldom';

import {adbVersion, runDeviceTool} from './device-tool-process.js';

const REPOSITORY_URL = 'https://dl.google.com/android/repository/';
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024;

async function download(filename, maxBytes, timeout) {
  const response = await fetch(new URL(filename, REPOSITORY_URL), {
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
  if (!response.ok || !response.body) {
    throw new Error(`Google's Android SDK repository returned HTTP ${response.status}.`);
  }

  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) {
      throw new Error('The download exceeds its expected size.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

export function parsePlatformToolsMetadata(xml) {
  let document;
  try {
    document = new DOMParser({
      onError: (_, message) => {
        throw new Error(message);
      },
    }).parseFromString(xml, 'application/xml');
  } catch (error) {
    throw new Error('Google returned invalid Android SDK repository metadata.', {cause: error});
  }
  const packages = Array.from(document.getElementsByTagName('remotePackage'));
  const stablePackage = packages.find(
    (entry) =>
      entry.getAttribute('path') === 'platform-tools' &&
      entry.getElementsByTagName('channelRef')[0]?.getAttribute('ref') === 'channel-0',
  );
  const archives = Array.from(stablePackage?.getElementsByTagName('archive') ?? []);
  const archive = archives.find((entry) => entry.getElementsByTagName('host-os')[0]?.textContent?.trim() === 'macosx');
  const complete = archive?.getElementsByTagName('complete')[0];
  const filename = complete?.getElementsByTagName('url')[0]?.textContent?.trim();
  const size = Number(complete?.getElementsByTagName('size')[0]?.textContent?.trim());
  const checksumElement = complete?.getElementsByTagName('checksum')[0];
  const checksum = checksumElement?.textContent?.trim().toLowerCase();
  // Google currently publishes SHA-1 without a type attribute in this repository feed.
  const algorithm = checksumElement?.getAttribute('type') || (checksum?.length === 64 ? 'sha256' : 'sha1');
  const validDigest = algorithm === 'sha256' ? /^[a-f0-9]{64}$/ : /^[a-f0-9]{40}$/;
  if (
    !filename ||
    !/^platform-tools_r\d+(?:\.\d+)*-darwin\.zip$/.test(filename) ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > MAX_ARCHIVE_BYTES ||
    !['sha1', 'sha256'].includes(algorithm) ||
    !checksum ||
    !validDigest.test(checksum)
  ) {
    throw new Error('Google did not publish usable verification metadata for stable macOS Platform-Tools.');
  }
  return {filename, size, checksum, algorithm};
}

export async function installManagedAdb(toolDirectory) {
  const destination = join(toolDirectory, 'platform-tools');
  const adb = join(destination, 'adb');
  if (await adbVersion(adb).catch(() => null)) {
    return adb;
  }

  const metadata = await download('repository2-1.xml', 10 * 1024 * 1024, 15_000);
  const {filename, size, checksum, algorithm} = parsePlatformToolsMetadata(metadata.toString('utf8'));
  const archive = await download(filename, size, 90_000);
  if (archive.length !== size || createHash(algorithm).update(archive).digest('hex') !== checksum) {
    throw new Error('The Platform-Tools download did not match Google’s verification metadata.');
  }

  const staging = await mkdtemp(join(toolDirectory, 'platform-tools-'));
  const zip = join(staging, filename);
  const link = join(staging, 'active');
  let published = false;
  try {
    await writeFile(zip, archive, {mode: 0o600, flag: 'wx'});
    await runDeviceTool('/usr/bin/unzip', ['-q', zip, '-d', staging], {timeout: 30_000});
    await rm(zip);
    await adbVersion(join(staging, 'platform-tools', 'adb'));

    // Publish the complete, validated directory at once, even when repairing a broken symlink.
    await symlink(join(basename(staging), 'platform-tools'), link);
    await rename(link, destination);
    published = true;
    return adb;
  } finally {
    if (!published) {
      await rm(staging, {recursive: true, force: true});
    }
  }
}
