import { generateRegion, serializeRegion } from './region.js';

// Generates a whole region off the main thread and transfers all unique TypedArray
// ArrayBuffers (Float32Array/Uint32Array/Uint16Array/Int32Array) with zero-copy postMessage.
const ctx = /** @type {any} */ (self);

/** Collect all unique transferable ArrayBuffers owned by TypedArray views in an object graph. */
function collectTransferables(root) {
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
      const keys = Object.keys(cur);
      for (let i = 0; i < keys.length; i++) stack.push(cur[keys[i]]);
    }
  }
  return Array.from(buffers);
}

ctx.onmessage = (ev) => {
  const msg = ev && ev.data;
  if (!msg) return;
  const data = serializeRegion(generateRegion(msg.seed, msg.detail));
  const transferables = collectTransferables(data);
  ctx.postMessage(data, transferables);
};
