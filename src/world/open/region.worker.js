import { generateRegion, serializeRegion } from './region.js';
import { Bucket } from './bucket.js';

// Generates a whole region (or serializes Bucket geometry payloads) off the main thread and
// transfers all unique TypedArray ArrayBuffers with zero-copy postMessage (A33 / P59, P60).
const ctx = /** @type {any} */ (self);

/**
 * Normalize any Bucket instances inside an object graph via Bucket.toTransferable()
 * so worker responses never fail structured-clone or lose zero-copy Transferable buffers.
 */
function normalizeBuckets(node, visited = new WeakSet()) {
  if (!node || typeof node !== 'object') return node;
  if (node instanceof Bucket || (typeof node.toTransferable === 'function' && typeof node.vCount === 'number')) {
    return node.toTransferable();
  }
  if (ArrayBuffer.isView(node) || node instanceof ArrayBuffer) return node;
  if (visited.has(node)) return node;
  visited.add(node);
  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i++) node[i] = normalizeBuckets(node[i], visited);
  } else {
    const keys = Object.keys(node);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k === 'transferList') continue;
      node[k] = normalizeBuckets(node[k], visited);
    }
  }
  return node;
}

/** Collect all unique transferable ArrayBuffers owned by TypedArray views or Bucket.toTransferable() payloads. */
export function collectTransferables(root) {
  const buffers = new Set();
  const visited = new Set();
  const stack = [root];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object') continue;
    if (ArrayBuffer.isView(cur)) {
      const buf = cur.buffer;
      if (buf instanceof ArrayBuffer && cur.byteOffset === 0 && cur.byteLength === buf.byteLength) {
        buffers.add(buf);
      }
      continue;
    }
    if (cur instanceof ArrayBuffer) {
      buffers.add(cur);
      continue;
    }
    if (visited.has(cur)) continue;
    visited.add(cur);
    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i++) stack.push(cur[i]);
    } else {
      // Honor explicit Bucket.toTransferable() transferList arrays when present
      if (Array.isArray(cur.transferList)) {
        for (let i = 0; i < cur.transferList.length; i++) {
          const b = cur.transferList[i];
          if (b instanceof ArrayBuffer) buffers.add(b);
        }
      }
      const keys = Object.keys(cur);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k === 'transferList') continue;
        stack.push(cur[k]);
      }
    }
  }
  return Array.from(buffers);
}

ctx.onmessage = (ev) => {
  const msg = ev && ev.data;
  if (!msg) return;
  const data = normalizeBuckets(serializeRegion(generateRegion(msg.seed, msg.detail)));
  const transferables = collectTransferables(data);
  ctx.postMessage(data, transferables);
};
