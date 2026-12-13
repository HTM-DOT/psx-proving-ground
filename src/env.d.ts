// Window properties the game sets or probes.
interface Window {
  __PSX_BOOTED__?: boolean;
  /** Debug hook, dev builds only (see main.js). */
  __PSX__?: any;
  /** Deterministic proof shots for visual review (see main.js). */
  __FORGE_PROOF__?: any;
  /** Old Safari prefix, probed by audio_engine.js. */
  webkitAudioContext?: typeof AudioContext;
}
