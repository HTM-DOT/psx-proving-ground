import { getStrings, onLangChange, t } from './i18n.js';

// Title screen: logo over the live scene (orbit camera spins the car) and four icon-only
// buttons. Names show on hover / focus-visible. Created once from src/main.js. (A42, A44, B39, P86)

const ICONS = {
  drive: '<path d="M7 5l13 7-13 7z"/>',
  vehicle: '<path d="M3 14l2-5h14l2 5v4h-2a2 2 0 0 1-4 0H9a2 2 0 0 1-4 0H3zM7 10v3h4v-3zm6 0v3h4v-3z" fill-rule="evenodd"/>',
  map: '<path d="M3 6l5.2-1.8v13.8L3 19.8zm7.2-1.2l3.6 1.2v13.8l-3.6-1.2zm5.6 1l5.2-1.8v13.8l-5.2 1.8z"/>',
  options: '<path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm8.5 3l-2-.4-.6-1.5 1.2-1.7-1.5-1.5-1.7 1.2-1.5-.6L14 4h-4l-.4 2.5-1.5.6-1.7-1.2-1.5 1.5 1.2 1.7-.6 1.5-2.5.4v2l2.5.4.6 1.5-1.2 1.7 1.5 1.5 1.7-1.2 1.5.6L10 20h4l.4-2.5 1.5-.6 1.7 1.2 1.5-1.5-1.2-1.7.6-1.5 2.5-.4z" fill-rule="evenodd"/>',
};
const icon = (n) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${ICONS[n]}</svg>`;

const CONSUMED_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Enter',
  'Space',
  'Escape',
]);

/**
 * @param {{ onDrive: () => void, onVehicle: (dir?: number) => string, onMap: (dir?: number) => string, onOptions: () => void,
 *           vehicleName: () => string, mapName: () => string }} h
 */
export function createTitleScreen(h) {
  let strings = getStrings('title');
  const el = document.createElement('div');
  el.id = 'psx-title';
  el.innerHTML = `
    <div class="tt-logo"><span class="tt-psx">PSX</span><span class="tt-name">${t('title.brand')}</span></div>
    <div class="tt-now"><span class="tt-car"></span><span class="tt-map"></span></div>
    <div class="tt-row">
      <button class="tt-btn tt-main" data-k="drive" aria-label="${strings.drive}">${icon('drive')}<span class="tt-tip">${strings.drive}</span></button>
      <button class="tt-btn" data-k="vehicle" aria-label="${strings.vehicle}">${icon('vehicle')}<span class="tt-tip">${strings.vehicle}</span></button>
      <button class="tt-btn" data-k="map" aria-label="${strings.map}">${icon('map')}<span class="tt-tip">${strings.map}</span></button>
      <button class="tt-btn" data-k="options" aria-label="${strings.options}">${icon('options')}<span class="tt-tip">${strings.options}</span></button>
    </div>`;
  document.body.appendChild(el);
  document.body.classList.add('psx-title');

  const brandEl = el.querySelector('.tt-name');
  const car = el.querySelector('.tt-car');
  const map = el.querySelector('.tt-map');
  const btns = el.querySelectorAll('.tt-btn');
  const refresh = () => { car.textContent = h.vehicleName(); map.textContent = h.mapName(); };
  refresh();

  // B39 / P86: Live language switching updates brand, button labels, aria-labels, and dynamic names
  const applyLang = () => {
    strings = getStrings('title');
    if (brandEl) brandEl.textContent = t('title.brand');
    btns.forEach((b) => {
      const k = b.getAttribute('data-k');
      if (!k || strings[k] === undefined) return;
      b.setAttribute('aria-label', strings[k]);
      const tip = b.querySelector('.tt-tip');
      if (tip) tip.textContent = strings[k];
    });
    refresh();
  };
  const unsubLang = onLangChange(applyLang);

  const state = { open: true };

  // P86: Only consume keys actually used by the Title Screen; never swallow global browser/debug shortcuts
  function onKey(e) {
    if (!state.open) return;
    if (!CONSUMED_KEYS.has(e.code)) return;

    if (e.code === 'Enter' || e.code === 'Space') {
      const active = document.activeElement;
      // C25: Respect focused title button/interactive element instead of unconditionally calling close()
      if (active && el.contains(active) && (active.classList.contains('tt-btn') || active.matches('button, input, select, textarea, a[href]'))) {
        e.preventDefault();
        e.stopImmediatePropagation();
        active.click();
        return;
      }
      close();
    } else if (e.code === 'Escape') {
      close();
    } else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') {
      run.vehicle(e.code === 'ArrowLeft' ? -1 : 1);
    } else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') {
      run.map(e.code === 'ArrowUp' ? -1 : 1);
    }
    e.preventDefault();
    e.stopImmediatePropagation();
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    // A42: Immediately remove capture keydown listener inside close() to prevent leaks on mouse/programmatic close
    window.removeEventListener('keydown', onKey, true);
    unsubLang();
    el.classList.add('tt-out');
    document.body.classList.remove('psx-title');
    setTimeout(() => el.remove(), 400);
    h.onDrive();
  }

  const run = {
    drive: close,
    vehicle: (dir) => { h.onVehicle(dir || 1); refresh(); },
    map: (dir) => { h.onMap(dir || 1); refresh(); },
    options: () => { close(); h.onOptions(); },
  };
  btns.forEach((b) => b.addEventListener('click', () => run[b.getAttribute('data-k')]()));

  window.addEventListener('keydown', onKey, true);
  state.close = close;
  state.refresh = refresh;
  return state;
}
