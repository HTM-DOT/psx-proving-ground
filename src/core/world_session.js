/**
 * PROP-88 / PROP-96: Decoupled time-of-day vs. precipitation weather controller.
 * Ensures toggling HEAVY RAIN at night preserves night time-of-day, dark sky,
 * nightFactor, and headlights instead of resetting to daylight.
 */
export function createWeatherController(deps) {
  let currentTimeId = 'day';
  let rainActive = false;

  function applySelection(wId) {
    const { weather, atmosphereMgr, scene, setAllHeadlights, onAfterChange } = deps;
    if (wId === 'rain') {
      rainActive = !rainActive;
    } else {
      currentTimeId = wId || 'day';
      if (currentTimeId === 'day') rainActive = false;
    }

    if (atmosphereMgr) {
      atmosphereMgr.setTimeMode(currentTimeId);
      atmosphereMgr.setRainActive(rainActive);
    }
    if (currentTimeId === 'auto' && scene && scene.userData) {
      scene.userData.weatherPreset = null;
    }

    let p = null;
    if (weather) {
      if (currentTimeId !== 'auto') {
        p = weather.apply(currentTimeId);
      }
      if (typeof weather.setRainActive === 'function') {
        p = weather.setRainActive(rainActive);
      }
      if (p && setAllHeadlights) {
        setAllHeadlights(Boolean(p.headlights || rainActive));
      }
    }
    if (onAfterChange) onAfterChange(currentTimeId, rainActive, p);
    return { timeId: currentTimeId, rainActive: rainActive, preset: p };
  }

  function reapplyAfterMapSwitch() {
    const { weather, atmosphereMgr } = deps;
    if (atmosphereMgr) {
      atmosphereMgr.setTimeMode(currentTimeId);
      atmosphereMgr.setRainActive(rainActive);
    }
    if (weather) {
      if (currentTimeId !== 'auto') weather.apply(currentTimeId);
      if (typeof weather.setRainActive === 'function') weather.setRainActive(rainActive);
    }
  }

  return {
    applySelection,
    reapplyAfterMapSwitch,
    getTimeId() { return currentTimeId; },
    isRainActive() { return rainActive; }
  };
}
