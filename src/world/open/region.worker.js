import { generateRegion, serializeRegion } from './region.js';

// Generates a whole region off the main thread; the heights buffer is transferred, not copied.
self.onmessage = (ev) => {
  const data = serializeRegion(generateRegion(ev.data.seed, ev.data.detail));
  self.postMessage(data, [data.heights.buffer]);
};
