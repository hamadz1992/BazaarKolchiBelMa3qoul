import crypto from 'node:crypto';

export const SNAPSHOT_UPLOAD_COLLECTIONS = [
  'products','customers','sales','debtors','expenses','returns','customerPayments',
  'inventoryMovements','categories','units','favoriteProducts','payments','cashSessions',
  'cashMovements','suppliers','supplierDebts','supplierPayments','saleRevisions',
  'productBarcodes','favorites'
];

export const SNAPSHOT_CHUNK_MAX_BYTES = 480 * 1024;
export const SNAPSHOT_UPLOAD_MAX_BYTES = 256 * 1024 * 1024;
export const SNAPSHOT_UPLOAD_MAX_CHUNKS = 5000;
export const SNAPSHOT_UPLOAD_MAX_ROWS = 2_000_000;

function bytes(value) {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

function *splitRows(rows, maxBytes) {
  let chunk = [];
  for (const row of rows) {
    const candidate = [...chunk, row];
    if (bytes(candidate) > maxBytes) {
      if (!chunk.length) throw new Error('A single snapshot row exceeds the safe upload chunk size.');
      yield chunk;
      chunk = [row];
      if (bytes(chunk) > maxBytes) throw new Error('A single snapshot row exceeds the safe upload chunk size.');
    } else {
      chunk = candidate;
    }
  }
  if (chunk.length) yield chunk;
}

export function createSnapshotUploadPlan(snapshot, {
  maxChunkBytes = SNAPSHOT_CHUNK_MAX_BYTES,
  maxTotalBytes = SNAPSHOT_UPLOAD_MAX_BYTES,
  maxChunks = SNAPSHOT_UPLOAD_MAX_CHUNKS,
  maxRows = SNAPSHOT_UPLOAD_MAX_ROWS
} = {}) {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    throw new Error('Snapshot payload must be an object.');
  }
  const metadata = { ...snapshot };
  const manifest = [];
  let totalChunks = 1; // metadata
  let totalRows = 0;
  let totalBytes = 0;

  for (const collection of SNAPSHOT_UPLOAD_COLLECTIONS) {
    const rows = snapshot[collection];
    if (!Array.isArray(rows)) throw new Error(`Snapshot collection ${collection} is missing.`);
    metadata[collection] = [];
    let chunkCount = 0;
    let collectionBytes = 0;
    for (const chunk of splitRows(rows, maxChunkBytes)) {
      chunkCount++;
      collectionBytes += bytes(chunk);
    }
    manifest.push({ collection, chunkCount, rowCount: rows.length });
    totalChunks += chunkCount;
    totalRows += rows.length;
    totalBytes += collectionBytes;
  }

  const metadataBytes = bytes(metadata);
  if (metadataBytes > maxChunkBytes) throw new Error('Snapshot metadata exceeds the safe upload chunk size.');
  totalBytes += metadataBytes;
  if (totalChunks > maxChunks + 1) throw new Error('Snapshot requires too many upload chunks.');
  if (totalRows > maxRows) throw new Error('Snapshot contains more rows than the configured safe limit.');
  if (totalBytes > maxTotalBytes) throw new Error('Snapshot exceeds the configured 256 MB upload limit.');
  return { metadata, manifest, totalChunks, totalRows, totalBytes, maxChunkBytes };
}

export function *iterateSnapshotUploadChunks(snapshot, plan) {
  const makeHash = value => crypto.createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex');
  yield {
    collection: '__meta', chunkIndex: 0, chunkCount: 1,
    payload: plan.metadata, rowCount: 0, payloadSha256: makeHash(plan.metadata)
  };

  for (const entry of plan.manifest) {
    let index = 0;
    for (const rows of splitRows(snapshot[entry.collection], plan.maxChunkBytes)) {
      yield {
        collection: entry.collection,
        chunkIndex: index++,
        chunkCount: entry.chunkCount,
        payload: rows,
        rowCount: rows.length,
        payloadSha256: makeHash(rows)
      };
    }
    if (index !== entry.chunkCount) throw new Error(`Snapshot collection ${entry.collection} changed while preparing upload.`);
  }
}
