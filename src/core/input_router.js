/**
 * PROP-95 / PROP-96 / D06: Sanitized global input router.
 * - Guards INPUT / TEXTAREA / contentEditable targets so typing SEED never fires hotkeys
 * - Resets all held keys on window blur so keys never stick
 * - Resolves BracketRight (]) conflict cleanly for manual upshift
 * - Separates Winch (U attach / J reel-in when attached) from Hide HUD (H)
 * - Routes KeyO through actions.togglePhotoMode and blocks gameplay hotkeys during Photo Mode / Replay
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
    // D07: Ignore browser/OS modifier chords (Ctrl/Meta/Alt)
    if (e.ctrlKey || e.metaKey || e.altKey) return;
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
    const photoActive = Boolean(st.survivalPhotoMgr && st.survivalPhotoMgr.photo && st.survivalPhotoMgr.photo.active);
    const replayActive = Boolean(st.replaySys && st.replaySys.isActive && st.replaySys.isActive());
    const modalCaptureActive = photoActive || replayActive;

    if (code === 'Digit1') { if (!modalCaptureActive) actions.selectCar('sedan90'); }
    else if (code === 'Digit2') { if (!modalCaptureActive) actions.selectCar('coupeGT'); }
    else if (code === 'Digit3') { if (!modalCaptureActive) actions.selectCar('rally96'); }
    else if (code === 'Digit4') { if (!modalCaptureActive) actions.selectCar('pickup4x4'); }
    else if (code === 'Digit5') { if (!modalCaptureActive) actions.selectCar('truckT65'); }
    else if (code === 'Digit6') { if (!modalCaptureActive) actions.selectCar('bus88'); }
    else if (code === 'Digit7') { if (!modalCaptureActive) actions.selectCar('monster99'); }
    else if (code === 'Digit8') { if (!modalCaptureActive) actions.selectCar('buggy04'); }
    else if (code === 'KeyU') {
      if (!modalCaptureActive && st.winchMgr && st.playerSim) {
        st.winchMgr.toggleAttach(st.playerSim, st.aiFleet ? st.aiFleet.getAISims() : []);
      }
    }
    else if (code === 'KeyJ') {
      if (!modalCaptureActive && !winchAttached && st.worldExtrasMgr && st.playerSim) {
        st.worldExtrasMgr.deploySpikeStripNear(st.playerSim);
      }
    }
    else if (code === 'KeyZ') {
      if (!modalCaptureActive && st.worldExtrasMgr) {
        const anchor = st.onFoot && st.onFoot.state && st.onFoot.state.active
          ? st.onFoot.state.pos
          : (st.playerSim ? st.playerSim.pos : null);
        st.worldExtrasMgr.setTornadoActive(!st.worldExtrasMgr.isTornadoActive(), anchor);
      }
    }
    else if (code === 'KeyO') {
      if (actions.togglePhotoMode) actions.togglePhotoMode();
      else if (st.survivalPhotoMgr) st.survivalPhotoMgr.togglePhotoMode(st.camera, st.canvas);
    }
    else if (code === 'Tab') actions.toggleSandbox();
    else if (code === 'Backquote') actions.toggleFullHUD();
    else if (code === 'KeyH' && !e.shiftKey) {
      if (photoActive) st.survivalPhotoMgr.toggleHideHud();
      else if (replayActive && st.replaySys.toggleHideHud) st.replaySys.toggleHideHud();
      else actions.toggleFullHUD();
    }
    else if (code === 'KeyB') {
      if (!modalCaptureActive && st.propsManager && st.playerSim) {
        st.propsManager.spawnPropInFront('barrel_explosive', st.playerSim);
      }
    }
    else if (code === 'KeyT') { if (!modalCaptureActive) actions.cycleTargetMode(); }
    else if ((code === 'BracketRight' || code === 'PageUp') && st.playerSim && isManual) {
      if (!modalCaptureActive) st.playerSim.shiftUp();
    }
    else if ((code === 'BracketLeft' || code === 'PageDown') && st.playerSim && isManual) {
      if (!modalCaptureActive) st.playerSim.shiftDown();
    }
    else if (code === 'BracketRight' && st.people && st.advanceClock) {
      if (!modalCaptureActive) st.advanceClock(60);
    }
    else if (code === 'KeyX') { if (!modalCaptureActive) actions.toggleXRay(); }
    else if (code === 'KeyC') { if (!modalCaptureActive) actions.cycleCamera(); }
    else if (code === 'KeyL') { if (!modalCaptureActive) actions.toggleSlowMo(); }
    else if (code === 'KeyR') { if (!modalCaptureActive) actions.resetAll(); }
    else if (code === 'KeyM') actions.toggleMute();
    else if (code === 'KeyV') { if (!modalCaptureActive) actions.recenterCamera(); }
    else if (code === 'KeyF') {
      if (photoActive) st.survivalPhotoMgr.cyclePhotoFilter(st.canvas);
      else if (!replayActive) actions.toggleOnFoot();
    }
    else if (code === 'KeyG') { if (!modalCaptureActive) actions.toggleTransmission(); }
    else if (code === 'KeyP') actions.toggleReplay();
    else if (code === 'KeyK') { if (!modalCaptureActive) actions.toggleCrashCam(); }
    else if (code === 'KeyI') { if (!modalCaptureActive) actions.toggleThermalVision(); }
    else if (code === 'KeyY' && !(st.onFoot && st.onFoot.state.active)) {
      if (!modalCaptureActive) actions.honk();
    }
    else if (code === 'KeyY' && !modalCaptureActive && actions.punch) actions.punch();
    else if (code === 'Space' && replayActive) st.replaySys.togglePlay();
  }

  function onKeyUp(e) {
    keys[e.code] = false;
  }

  function onBlur() {
    clearHeldKeys(keys);
    if (onStopDrag) onStopDrag();
  }

  function onVisibilityChange() {
    if (typeof document !== 'undefined' && document.hidden) onBlur();
  }

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur, { passive: true });
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
  }

  return {
    onKeyDown,
    onKeyUp,
    onBlur,
    dispose() {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibilityChange);
      }
    }
  };
}
