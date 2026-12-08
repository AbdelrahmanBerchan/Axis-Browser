'use strict';

let lz4js = null;
try {
  lz4js = require('lz4js');
} catch (_) {}

function headerOk(buffer) {
  return !!(
    buffer &&
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 8) === 'mozLz40\0'
  );
}

/** JS: raw LZ4 block after the mozLz40 header (Firefox jsonlz4). */
function decompressMozLz4Js(buffer) {
  if (!headerOk(buffer) || !lz4js || typeof lz4js.decompressBlock !== 'function') return null;
  const outSize = buffer.readUInt32LE(8);
  if (!outSize || outSize > 64 * 1024 * 1024) return null;
  const compressed = buffer.subarray(12);
  try {
    const dst = new Uint8Array(outSize);
    const written = lz4js.decompressBlock(compressed, dst, 0, compressed.length, 0);
    if (!written || written < outSize * 0.5) return null;
    return Buffer.from(dst.subarray(0, written)).toString('utf8');
  } catch (_) {
    return null;
  }
}

function decompressMozLz4(buffer) {
  return decompressMozLz4Js(buffer);
}

module.exports = { decompressMozLz4, decompressMozLz4Js };
