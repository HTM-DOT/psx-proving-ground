import { generateRegion, serializeRegion } from './region.js';

// Generates a whole region off the main thread; the heights buffer is transferred, not copied.
const ctx = /** @type {any} */ (self);
ctx.onmessage = (ev) => {
  const data = serializeRegion(generateRegion(ev.data.seed, ev.data.detail));
  ctx.postMessage(data, [data.heights.buffer]);
};
