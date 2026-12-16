/**
 * PROP-96 / A45 / P90:
 * 1. Zero-allocation frame scratch pools & hoisted hot-path helpers.
 * 2. Fixed-Timestep Accumulator loop (FIXED_DT = 1/60, MAX_SUBSTEPS = 3, clamped rawDt <= 0.1s)
 *    with backward compatibility for single-callback tick(dt) callers.
 */

export const FIXED_DT = 1 / 60;
export const MAX_SUBSTEPS = 3;
export const MAX_FRAME_DT = 0.1;

export function createFrameScratch() {
  const pedWheelPool = [];
  const pedWheels = [];
  const footBumpPool = [];
  const footBumps = [];
  const poseOpts = {
    counterIdle: true,
    idleTime: 0,
    headYaw: 0
  };
  const walkerPoseOpts = {
    airborne: false,
    vy: 0,
    staggerT: 0,
    umbrella: false,
    doorOpenTimer: 0
  };
  const ambienceOpts = {
    indoor: false,
    rainIntensity: 0,
    nightFactor: 0,
    urbanFactor: 0.65,
    coastalFactor: 0,
    sheltered: false
  };

  let pwCursor = 0;
  let fbCursor = 0;

  function resetPedWheels() {
    pedWheels.length = 0;
    pwCursor = 0;
  }

  function pushPedWheel(wx, wz, wyaw, whw, whl, wvx, wvz, isPl) {
    let wObj = pedWheelPool[pwCursor];
    if (!wObj) {
      wObj = { x: 0, z: 0, yaw: 0, hw: 0, hl: 0, vx: 0, vz: 0, player: false };
      pedWheelPool[pwCursor] = wObj;
    }
    pwCursor++;
    wObj.x = wx; wObj.z = wz; wObj.yaw = wyaw; wObj.hw = whw; wObj.hl = whl;
    wObj.vx = wvx; wObj.vz = wvz; wObj.player = isPl;
    pedWheels.push(wObj);
  }

  function resetFootBumps() {
    footBumps.length = 0;
    fbCursor = 0;
  }

  function pushFootBump(bx, by, bz, byaw, bhw, bhl, bh, bvx, bvz) {
    let bObj = footBumpPool[fbCursor];
    if (!bObj) {
      bObj = { x: 0, y: 0, z: 0, yaw: 0, hw: 0, hl: 0, h: 1.45, vx: 0, vz: 0 };
      footBumpPool[fbCursor] = bObj;
    }
    fbCursor++;
    bObj.x = bx; bObj.y = by; bObj.z = bz; bObj.yaw = byaw;
    bObj.hw = bhw; bObj.hl = bhl; bObj.h = bh; bObj.vx = bvx; bObj.vz = bvz;
    footBumps.push(bObj);
  }

  return {
    pedWheels,
    footBumps,
    poseOpts,
    walkerPoseOpts,
    ambienceOpts,
    resetPedWheels,
    pushPedWheel,
    resetFootBumps,
    pushFootBump
  };
}

/**
 * A45 / P90: Fixed-Timestep Accumulator game loop.
 *
 * Accepts either:
 *   - `{ beforeFrame?(rawDt), stepFixed(fixedDt), render?(alpha, rawDt) }`
 *   - a single `tick(dt)` function (backward-compatible mode: runs `tick(FIXED_DT)` inside accumulator)
 *
 * If `beforeFrame(rawDt)` returns `false`, fixed simulation & render are skipped for that frame
 * (useful when photo mode or replay mode handles its own frame).
 */
export function createFixedTimestepLoop(config) {
  const isFn = typeof config === 'function';
  const beforeFrame = (!isFn && config && typeof config.beforeFrame === 'function') ? config.beforeFrame : null;
  const stepFixed = isFn ? config : (config && typeof config.stepFixed === 'function' ? config.stepFixed : null);
  const render = (!isFn && config && typeof config.render === 'function') ? config.render : null;
  const fixedDt = (!isFn && config && Number.isFinite(config.fixedDt) && config.fixedDt > 0) ? config.fixedDt : FIXED_DT;
  const maxSubsteps = (!isFn && config && Number.isFinite(config.maxSubsteps) && config.maxSubsteps >= 1)
    ? Math.floor(config.maxSubsteps)
    : MAX_SUBSTEPS;
  const maxFrameDt = (!isFn && config && Number.isFinite(config.maxFrameDt) && config.maxFrameDt > 0)
    ? config.maxFrameDt
    : MAX_FRAME_DT;

  let accumulator = 0;
  let lastTs = 0;
  let running = false;
  let rafId = 0;

  function onFrame(now) {
    if (!running) return;
    rafId = requestAnimationFrame(onFrame);

    let rawDt = fixedDt;
    if (lastTs > 0 && Number.isFinite(now)) {
      rawDt = (now - lastTs) * 0.001;
    }
    lastTs = Number.isFinite(now) ? now : (performance.now ? performance.now() : 0);
    if (!Number.isFinite(rawDt) || rawDt < 0) rawDt = 0;
    if (rawDt > maxFrameDt) rawDt = maxFrameDt;

    if (beforeFrame && beforeFrame(rawDt) === false) {
      accumulator = 0;
      return;
    }

    accumulator += rawDt;
    // the last substep of a frame is flagged so callers can run heavy world/AI updates once per frame
    const due = Math.min(maxSubsteps, Math.floor(accumulator / fixedDt + 1e-9));
    for (let steps = 0; steps < due; steps++) {
      if (stepFixed) stepFixed(fixedDt, steps === due - 1, due);
      accumulator -= fixedDt;
    }
    // Spiral-of-death guard: shed excess backlog if tab lagged behind maxSubsteps
    if (accumulator >= fixedDt) {
      accumulator = accumulator % fixedDt;
    }

    if (render) {
      render(accumulator / fixedDt, rawDt);
    }
  }

  function start() {
    if (running) return;
    running = true;
    lastTs = 0;
    accumulator = 0;
    rafId = requestAnimationFrame(onFrame);
  }

  function stop() {
    running = false;
    if (rafId && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = 0;
  }

  function reset() {
    accumulator = 0;
    lastTs = 0;
  }

  function isRunning() {
    return running;
  }

  return {
    start,
    stop,
    reset,
    isRunning,
    FIXED_DT: fixedDt,
    MAX_SUBSTEPS: maxSubsteps
  };
}
