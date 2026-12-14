/**
 * PROP-95 / PROP-96: Sanitized global input router.
 * - Guards INPUT / TEXTAREA / contentEditable targets so typing SEED never fires hotkeys
 * - Resets all held keys on window blur so keys never stick
 * - Resolves BracketRight (]) conflict cleanly for manual upshift
 * - Separates Winch (U attach / J reel-in when attached) from Hide HUD (H)
 */
export function isTextInputTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || Boolean(target.isContentEditable);
}

export function clearHeldKeys(keys) {
  if (!keys) return;
  const ks = Object.keys(keys);
  for (let i = 0; i < ks.length; i++) {
    keys[ks[i]] = false;
  }
}

export function attachInputRouter(deps) {
  const { keys, actions, getState, onStopDrag } = deps;

  function onKeyDown(e) {
    // PROP-95: Immediate guard when typing in SEED or any input/textarea
    if (isTextInputTarget(e.target)) return;

    const st = getState();
    if (st.unlockAudio) st.unlockAudio();
    const code = e.code;
    keys[code] = true;
    if (code === 'Space' || code === 'Tab' || code === 'ArrowUp' || code === 'ArrowDown' || code === 'ArrowLeft' || code === 'ArrowRight') {
      e.preventDefault();
    }
    if (e.repeat) return;

    const winchAttached = Boolean(st.winchMgr && st.winchMgr.getState && st.winchMgr.getState().attached);
    const isManual = Boolean(st.tuning && st.tuning.transmissionMode === 'manual');

    if (code === 'Digit1') actions.selectCar('sedan90');
    else if (code === 'Digit2') actions.selectCar('coupeGT');
    else if (code === 'Digit3') actions.selectCar('rally96');
    else if (code === 'Digit4') actions.selectCar('pickup4x4');
    else if (code === 'Digit5') actions.selectCar('truckT65');
    else if (code === 'Digit6') actions.selectCar('bus88');
    else if (code === 'Digit7') actions.selectCar('monster99');
    else if (code === 'Digit8') actions.selectCar('buggy04');
    else if (code === 'KeyU' && st.winchMgr && st.playerSim) {
      st.winchMgr.toggleAttach(st.playerSim, st.aiFleet ? st.aiFleet.getAISims() : []);
    }
    else if (code === 'KeyJ' && !winchAttached && st.worldExtrasMgr && st.playerSim) {
      st.worldExtrasMgr.deploySpikeStripNear(st.playerSim);
    }
    else if (code === 'KeyZ' && st.worldExtrasMgr) {
      const anchor = st.onFoot && st.onFoot.state && st.onFoot.state.active
        ? st.onFoot.state.pos
        : (st.playerSim ? st.playerSim.pos : null);
      st.worldExtrasMgr.setTornadoActive(!st.worldExtrasMgr.isTornadoActive(), anchor);
    }
    else if (code === 'KeyO' && st.survivalPhotoMgr) st.survivalPhotoMgr.togglePhotoMode(st.camera, st.canvas);
    else if (code === 'Tab') actions.toggleSandbox();
    else if (code === 'Backquote') actions.toggleFullHUD();
    else if (code === 'KeyH') {
      if (st.survivalPhotoMgr && st.survivalPhotoMgr.photo.active) st.survivalPhotoMgr.toggleHideHud();
      else if (st.replaySys && st.replaySys.isActive() && st.replaySys.toggleHideHud) st.replaySys.toggleHideHud();
      else actions.toggleFullHUD();
    }
    else if (code === 'KeyB' && st.propsManager && st.playerSim) st.propsManager.spawnPropInFront('barrel_explosive', st.playerSim);
    else if (code === 'KeyT') actions.cycleTargetMode();
    else if ((code === 'BracketRight' || code === 'PageUp') && st.playerSim && isManual) {
      st.playerSim.shiftUp();
    }
    else if ((code === 'BracketLeft' || code === 'PageDown') && st.playerSim && isManual) {
      st.playerSim.shiftDown();
    }
    else if (code === 'BracketRight' && st.people && st.advanceClock) {
      st.advanceClock(60);
    }
    else if (code === 'KeyX') actions.toggleXRay();
    else if (code === 'KeyC') actions.cycleCamera();
    else if (code === 'KeyL') actions.toggleSlowMo();
    else if (code === 'KeyR') actions.resetAll();
    else if (code === 'KeyM') actions.toggleMute();
    else if (code === 'KeyV') actions.recenterCamera();
    else if (code === 'KeyF') {
      if (st.survivalPhotoMgr && st.survivalPhotoMgr.photo.active) st.survivalPhotoMgr.cyclePhotoFilter(st.canvas);
      else actions.toggleOnFoot();
    }
    else if (code === 'KeyG') actions.toggleTransmission();
    else if (code === 'KeyP') actions.toggleReplay();
    else if (code === 'KeyK') actions.toggleCrashCam();
    else if (code === 'KeyI') actions.toggleThermalVision();
    else if (code === 'KeyY' && !(st.onFoot && st.onFoot.state.active)) actions.honk();
    else if (code === 'Space' && st.replaySys && st.replaySys.isActive()) st.replaySys.togglePlay();
  }

  function onKeyUp(e) {
    keys[e.code] = false;
  }

  function onBlur() {
    clearHeldKeys(keys);
    if (onStopDrag) onStopDrag();
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur, { passive: true });

  return {
    onKeyDown,
    onKeyUp,
    onBlur,
    dispose() {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    }
  };
}
