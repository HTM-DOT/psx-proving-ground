import { clamp } from '../shared/math.js';

// On-screen controls for phones: drag on the left half to steer (or 2D walk when on foot),
// pedals on the right (or jump/interact when on foot), icon buttons for camera / reset / x-ray / door.
// Created once from src/main.js; read every frame.

/** Horizontal drag (px from where the finger landed) -> steer -1..1. */
export function steerFromDrag(dx, range) {
  const dead = range * 0.06;
  if (Math.abs(dx) <= dead) return 0;
  return clamp((dx - Math.sign(dx) * dead) / (range - dead), -1, 1);
}

/** Finger-first devices start with the overlay; others get it on their first touch. */
export function isTouchDevice(win) {
  return !!(win.matchMedia && win.matchMedia('(pointer: coarse)').matches);
}

const ICONS = {
  gas: '<path d="M12 4l7 9h-4v7H9v-7H5z"/>',
  brake: '<path d="M12 20l-7-9h4V4h6v7h4z"/>',
  hand: '<rect x="6" y="5" width="12" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="2.4"/><text x="12" y="16" font-size="9" text-anchor="middle" font-family="monospace" font-weight="bold">P</text>',
  jump: '<path d="M12 4l6 6h-4v6h-4v-6H6z"/><rect x="5" y="18" width="14" height="2.4"/>',
  punch: '<rect x="6" y="8" width="11" height="9" rx="2"/><rect x="4" y="10" width="3" height="5" rx="1"/><path d="M8 8V6h2v2M11 8V5.5h2V8M14 8V6h2v2"/>',
  use: '<rect x="5" y="5" width="14" height="14" rx="2" fill="none" stroke="currentColor" stroke-width="2.2"/><text x="12" y="16" font-size="10" text-anchor="middle" font-family="monospace" font-weight="bold">E</text>',
  camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="13" r="3.5"/>',
  reset: '<path d="M12 5a7 7 0 1 1-6.6 4.7" fill="none" stroke="currentColor" stroke-width="2.4"/><path d="M3 4l3 6 5-3z"/>',
  door: '<path d="M6 3h10v18H6z" fill="none" stroke="currentColor" stroke-width="2.2"/><circle cx="13" cy="12" r="1.6"/><path d="M18 8l3 4-3 4"/>',
  xray: '<rect x="4" y="7" width="16" height="10" rx="3" fill="none" stroke="currentColor" stroke-width="2" stroke-dasharray="3 2"/><circle cx="12" cy="12" r="2.5"/>',
};
const svg = (name) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${ICONS[name]}</svg>`;

// capture keeps a finger that slides off its button counted; it can throw when the pointer is already gone
function capture(el, e) {
  try { el.setPointerCapture(e.pointerId); } catch { /* pointer already released */ }
}

export function createTouchControls(actions, win = window) {
  const input = { active: false, steer: 0, moveY: 0, throttle: 0, brake: 0, handbrake: 0, jump: 0 };
  let root = null;

  function build() {
    if (root) return;
    root = document.createElement('div');
    root.id = 'psx-touch';
    root.innerHTML = `
      <div class="t-steer"><div class="t-knob"></div></div>
      <button class="t-btn t-gas" aria-label="Accelerate / Walk forward">${svg('gas')}</button>
      <button class="t-btn t-brake" aria-label="Brake / Walk back">${svg('brake')}</button>
      <button class="t-btn t-hand" aria-label="Handbrake">${svg('hand')}</button>
      <button class="t-btn t-jump" aria-label="Jump">${svg('jump')}</button>
      <button class="t-btn t-use" data-act="interact" aria-label="Interact">${svg('use')}</button>
      <button class="t-btn t-punch" data-act="punch" aria-label="Punch">${svg('punch')}</button>
      <div class="t-top">
        <button class="t-btn t-small" data-act="cycleCamera" aria-label="Camera">${svg('camera')}</button>
        <button class="t-btn t-small" data-act="toggleXRay" aria-label="X-ray">${svg('xray')}</button>
        <button class="t-btn t-small" data-act="resetAll" aria-label="Reset">${svg('reset')}</button>
        <button class="t-btn t-small" data-act="toggleOnFoot" aria-label="Get out or in">${svg('door')}</button>
      </div>`;
    document.body.appendChild(root);
    document.body.classList.add('psx-touch');
    input.active = true;

    // steering / 2D walk zone: the finger's landing point is the stick centre
    const zone = root.querySelector('.t-steer');
    const knob = root.querySelector('.t-knob');
    let steerId = null; let x0 = 0; let y0 = 0;
    const range = () => Math.max(60, win.innerWidth * 0.12);
    zone.addEventListener('pointerdown', (e) => {
      if (steerId !== null) return;
      steerId = e.pointerId; x0 = e.clientX; y0 = e.clientY; capture(zone, e);
      knob.style.left = e.clientX + 'px'; knob.style.top = e.clientY + 'px'; knob.classList.add('on');
    });
    zone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== steerId) return;
      const r = range();
      input.steer = steerFromDrag(e.clientX - x0, r);
      const onFootMode = document.body.classList.contains('on-foot');
      input.moveY = onFootMode ? -steerFromDrag(e.clientY - y0, r) : 0;
      const ty = onFootMode ? (-input.moveY * r * 0.5) : 0;
      knob.style.transform = `translate(-50%,-50%) translate(${input.steer * r * 0.5}px, ${ty}px)`;
    });
    const endSteer = (e) => {
      if (e.pointerId !== steerId) return;
      steerId = null; input.steer = 0; input.moveY = 0; knob.classList.remove('on'); knob.style.transform = '';
    };
    zone.addEventListener('pointerup', endSteer);
    zone.addEventListener('pointercancel', endSteer);
    zone.addEventListener('lostpointercapture', endSteer);

    // held pedals + jump button
    const pedalBtns = [];
    for (const [cls, key] of [['t-gas', 'throttle'], ['t-brake', 'brake'], ['t-hand', 'handbrake'], ['t-jump', 'jump']]) {
      const b = root.querySelector('.' + cls);
      pedalBtns.push(b);
      const on = (e) => { input[key] = 1; b.classList.add('down'); capture(b, e); };
      const off = () => { input[key] = 0; b.classList.remove('down'); };
      b.addEventListener('pointerdown', on);
      b.addEventListener('pointerup', off);
      b.addEventListener('pointercancel', off);
      b.addEventListener('lostpointercapture', off);
    }

    // D08: Zero steer & held pedals on window blur / tab visibility change so controls never stick
    const resetAllTouch = () => {
      steerId = null;
      input.steer = 0;
      input.moveY = 0;
      input.throttle = 0;
      input.brake = 0;
      input.handbrake = 0;
      input.jump = 0;
      knob.classList.remove('on');
      knob.style.transform = '';
      for (let i = 0; i < pedalBtns.length; i++) {
        if (pedalBtns[i]) pedalBtns[i].classList.remove('down');
      }
    };
    win.addEventListener('blur', resetAllTouch, { passive: true });
    document.addEventListener('visibilitychange', resetAllTouch);

    // one-shot buttons
    root.querySelectorAll('[data-act]').forEach((b) => {
      b.addEventListener('pointerdown', () => { const fn = actions[b.dataset.act]; if (fn) fn(); });
    });
  }

  if (isTouchDevice(win)) build();
  else win.addEventListener('touchstart', build, { once: true, passive: true });
  return input;
}
