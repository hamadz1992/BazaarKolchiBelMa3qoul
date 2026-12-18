import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';

function defaultFilePath() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'BazaarKolchiBelMa3qoul', 'Sync', 'cloud-copy-v1.json.gz');
}

function checksum(storeId, version, snapshot) {
  return crypto.createHash('sha256')
    .update(JSON.stringify({ storeId: String(storeId), version: Number(version), snapshot }))
    .digest('hex');
}

export function createCloudCopyCache({ filePath = defaultFilePath() } = {}) {
  const target = path.resolve(filePath);

  async function load(expectedStoreId) {
    try {
      const packed = await fs.readFile(target);
      if (!packed.length || packed.length > 200 * 1024 * 1024) return null;
      const envelope = JSON.parse(gunzipSync(packed, { maxOutputLength: 256 * 1024 * 1024 }).toString('utf8'));
      if (envelope?.format !== 'bazaar-cloud-copy-v1' ||
          String(envelope.storeId || '') !== String(expectedStoreId || '') ||
          !Number.isSafeInteger(Number(envelope.version)) || Number(envelope.version) <= 0 ||
          !envelope.snapshot || typeof envelope.snapshot !== 'object' ||
          !/^[a-f0-9]{64}$/.test(String(envelope.sha256 || ''))) return null;
      const expected = checksum(envelope.storeId, envelope.version, envelope.snapshot);
      if (!crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(envelope.sha256, 'hex'))) return null;
      return { storeId: String(envelope.storeId), version: Number(envelope.version), snapshot: envelope.snapshot };
    } catch {
      return null;
    }
  }

  async function save(copy) {
    const storeId = String(copy?.storeId || '');
    const version = Number(copy?.version);
    if (!storeId || !Number.isSafeInteger(version) || version <= 0 ||
        !copy?.snapshot || typeof copy.snapshot !== 'object') {
      throw new Error('Refusing to persist an incomplete cloud snapshot comparison base.');
    }
    const envelope = {
      format: 'bazaar-cloud-copy-v1',
      storeId,
      version,
      sha256: checksum(storeId, version, copy.snapshot),
      snapshot: copy.snapshot
    };
    const bytes = gzipSync(Buffer.from(JSON.stringify(envelope), 'utf8'));
    await fs.mkdir(path.dirname(target), { recursive: true });
    const temporary = target + '.' + process.pid + '.tmp';
    try {
      await fs.writeFile(temporary, bytes, { mode: 0o600 });
      await fs.rename(temporary, target);
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  return { load, save, filePath: target };
}
