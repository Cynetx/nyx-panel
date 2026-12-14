import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import axios from 'axios';

export async function ensureXrayBinary(): Promise<string> {
  const dir = path.join(process.cwd(), 'bin');
  const windows = process.platform === 'win32';
  const executable = windows ? 'xray.exe' : 'xray';
  const binary = path.join(dir, executable);
  fs.mkdirSync(dir, { recursive: true });
  const check = (file: string) => {
    if (!windows) fs.chmodSync(file, 0o755);
    if (!execFileSync(file, ['version'], { encoding: 'utf8', timeout: 5000 }).includes('Xray'))
      throw new Error('Unrecognized Xray executable.');
  };
  if (fs.existsSync(binary)) {
    try { check(binary); return binary; } catch { /* Replace an incompatible bundled binary. */ }
  }
  if (!['win32', 'linux'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch))
    throw new Error('Install a compatible Xray executable in ' + dir);
  const asset = 'Xray-' + (windows ? 'windows' : 'linux') + (process.arch === 'arm64' ? '-arm64-v8a' : '-64') + '.zip';
  const release = await axios.get('https://api.github.com/repos/XTLS/Xray-core/releases/latest', { timeout: 15000 });
  const metadata = release.data.assets?.find((a: {name: string}) => a.name === asset);
  if (!/^sha256:[a-f0-9]{64}$/.test(metadata?.digest || '')) throw new Error('Missing official Xray archive checksum.');
  const staging = fs.mkdtempSync(path.join(dir, 'download-'));
  const zip = path.join(staging, 'xray.zip');
  try {
    const supplied = path.join(dir, 'xray.zip');
    const bytes = fs.existsSync(supplied) ? fs.readFileSync(supplied) :
      Buffer.from((await axios.get(metadata.browser_download_url, { responseType: 'arraybuffer', timeout: 90000, maxContentLength: 128 << 20 })).data);
    if ('sha256:' + createHash('sha256').update(bytes).digest('hex') !== metadata.digest)
      throw new Error('Xray archive checksum mismatch.');
    fs.writeFileSync(zip, bytes, { mode: 0o600 });
    if (windows) {
      execFileSync('powershell', ['-NoProfile', '-Command', 'Expand-Archive -LiteralPath $env:NYX_ARCHIVE -DestinationPath $env:NYX_STAGE -Force'],
        { env: { ...process.env, NYX_ARCHIVE: zip, NYX_STAGE: staging }, timeout: 60000 });
    } else {
      execFileSync('unzip', ['-q', zip, '-d', staging], { timeout: 60000 });
    }
    check(path.join(staging, executable));
    for (const name of ['geoip.dat', 'geosite.dat', 'wintun.dll', executable]) {
      if (fs.existsSync(path.join(staging, name))) fs.renameSync(path.join(staging, name), path.join(dir, name));
    }
    return binary;
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}
