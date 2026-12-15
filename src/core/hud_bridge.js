import * as THREE from 'three';
import { clamp } from '../shared/math.js';

/**
 * A44 / P84 / P90: Clean HUD Banner, Subtitle, Diegetic Prompt & Clock Bridge.
 * Leaves layout authority entirely to styles.css (--hud-top-safe: 96px on #psx-live-banner,
 * and CSS rules for #psx-diegetic-prompt / #psx-subtitle) with ZERO conflicting inline cssText.
 */
export function createHudBridge(hudRoot) {
  const _domTextCache = new WeakMap();
  const _domDisplayCache = new WeakMap();
  const _projScratch = new THREE.Vector3();

  function setText(el, str) {
    if (!el) return;
    const s = String(str);
    if (_domTextCache.get(el) !== s) {
      _domTextCache.set(el, s);
      el.textContent = s;
    }
  }

  function setDisplay(el, val) {
    if (!el) return;
    if (_domDisplayCache.get(el) !== val) {
      _domDisplayCache.set(el, val);
      el.style.display = val;
    }
  }

  // Diegetic world-space prompt (styled via #psx-diegetic-prompt in styles.css)
  const diegeticPromptEl = document.createElement('div');
  diegeticPromptEl.id = 'psx-diegetic-prompt';
  diegeticPromptEl.style.left = '0';
  diegeticPromptEl.style.top = '0';
  diegeticPromptEl.style.willChange = 'transform';
  diegeticPromptEl.style.display = 'none';
  if (hudRoot) hudRoot.appendChild(diegeticPromptEl);

  // Pedestrian bark / emergency alert subtitle (styled via #psx-subtitle in styles.css)
  const subtitleEl = document.createElement('div');
  subtitleEl.id = 'psx-subtitle';
  subtitleEl.style.display = 'none';
  if (hudRoot) hudRoot.appendChild(subtitleEl);

  // Top live status banner (styled exclusively via #psx-live-banner & --hud-top-safe in styles.css)
  const statusBanner = document.createElement('div');
  statusBanner.id = 'psx-live-banner';
  statusBanner.style.display = 'none';
  if (hudRoot) hudRoot.appendChild(statusBanner);

  // Open-world time-of-day clock (styled via #psx-clock in styles.css)
  const clockEl = document.createElement('div');
  clockEl.id = 'psx-clock';
  clockEl.style.display = 'none';
  if (hudRoot) hudRoot.appendChild(clockEl);

  let cachedVw = (typeof window !== 'undefined' && window.innerWidth) ? window.innerWidth : 1280;
  let cachedVh = (typeof window !== 'undefined' && window.innerHeight) ? window.innerHeight : 720;
  let diegeticLastText = '';
  let diegeticLastX = -99999;
  let diegeticLastY = -99999;
  let diegeticLastClosed = null;
  let subtitleTimer = 0;
  let clockShown = '';

  function syncViewport(vw, vh) {
    if (Number.isFinite(vw) && vw > 0) cachedVw = vw;
    if (Number.isFinite(vh) && vh > 0) cachedVh = vh;
  }

  function setDiegeticPrompt(worldX, worldY, worldZ, text, isClosed, camera) {
    if (!text || !camera) {
      setDisplay(diegeticPromptEl, 'none');
      return;
    }
    _projScratch.set(worldX, worldY, worldZ).project(camera);
    if (_projScratch.z > 1.0 || _projScratch.z < -1.0) {
      setDisplay(diegeticPromptEl, 'none');
      return;
    }
    const sx = clamp((_projScratch.x * 0.5 + 0.5) * cachedVw, 90, cachedVw - 90);
    const sy = clamp((-_projScratch.y * 0.5 + 0.5) * cachedVh, 64, cachedVh - 54);
    const rx = Math.round(sx);
    const ry = Math.round(sy);
    if (rx !== diegeticLastX || ry !== diegeticLastY) {
      diegeticLastX = rx;
      diegeticLastY = ry;
      diegeticPromptEl.style.transform = 'translate3d(' + rx + 'px,' + ry + 'px,0) translate(-50%,-100%)';
    }
    const closedFlag = !!isClosed;
    if (closedFlag !== diegeticLastClosed) {
      diegeticLastClosed = closedFlag;
      diegeticPromptEl.style.borderColor = closedFlag ? '#b83a30' : '#d9a02b';
    }
    if (text !== diegeticLastText) {
      diegeticPromptEl.textContent = text;
      diegeticLastText = text;
    }
    setDisplay(diegeticPromptEl, 'block');
  }

  function showSubtitle(text, durSec, isAlert) {
    if (!text) return;
    setText(subtitleEl, text);
    subtitleEl.style.borderColor = isAlert ? '#d94436' : '#6b7b8c';
    setDisplay(subtitleEl, 'block');
    subtitleTimer = Math.max(subtitleTimer, durSec || 2.8);
  }

  function stepSubtitle(dt) {
    if (subtitleTimer > 0) {
      subtitleTimer = Math.max(0, subtitleTimer - dt);
      if (subtitleTimer <= 0) setDisplay(subtitleEl, 'none');
    }
  }

  function setBanner(text) {
    if (!text) {
      setDisplay(statusBanner, 'none');
      return;
    }
    setDisplay(statusBanner, 'block');
    setText(statusBanner, text);
  }

  function hideBanner() {
    setDisplay(statusBanner, 'none');
  }

  function updateClock(visible, gameMinute) {
    const on = !!visible;
    setDisplay(clockEl, on ? 'block' : 'none');
    if (!on) return;
    const m = Math.floor(gameMinute) % (24 * 60);
    const h = Math.floor(m / 60);
    const mm = m % 60;
    const txt = (h % 12 || 12) + ':' + (mm < 10 ? '0' : '') + mm + (h < 12 ? ' AM' : ' PM');
    if (txt !== clockShown) {
      setText(clockEl, txt);
      clockShown = txt;
    }
  }

  return {
    statusBanner,
    subtitleEl,
    diegeticPromptEl,
    clockEl,
    setText,
    setDisplay,
    setBanner,
    hideBanner,
    showSubtitle,
    stepSubtitle,
    setDiegeticPrompt,
    updateClock,
    syncViewport
  };
}
