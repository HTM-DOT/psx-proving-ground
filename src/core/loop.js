/**
 * PROP-96: Zero-allocation frame scratch pools & hoisted hot-path helpers
 * extracted from main.js frame() so the 60 Hz simulation loop allocates 0 objects/frame.
 */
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
