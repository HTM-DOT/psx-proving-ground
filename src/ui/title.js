// Title screen: logo over the live scene (orbit camera spins the car) and four icon-only
// buttons. Names show on hover / long-press. Created once from src/main.js.

const ICONS = {
  drive: '<path d="M8 5l12 7-12 7z"/>',
  vehicle: '<path d="M3 14l2-5h14l2 5v4h-2a2 2 0 0 1-4 0H9a2 2 0 0 1-4 0H3z"/><rect x="7" y="10" width="4" height="3" fill="#15171c"/><rect x="13" y="10" width="4" height="3" fill="#15171c"/>',
  map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M9 4v14M15 6v14" stroke="currentColor" stroke-width="2"/>',
  options: '<path d="M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm8.5 3l-2-.4-.6-1.5 1.2-1.7-1.5-1.5-1.7 1.2-1.5-.6L14 4h-4l-.4 2.5-1.5.6-1.7-1.2-1.5 1.5 1.2 1.7-.6 1.5-2.5.4v2l2.5.4.6 1.5-1.2 1.7 1.5 1.5 1.7-1.2 1.5.6L10 20h4l.4-2.5 1.5-.6 1.7 1.2 1.5-1.5-1.2-1.7.6-1.5 2.5-.4z" fill-rule="evenodd"/>',
};
const icon = (n) => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${ICONS[n]}</svg>`;

/**
 * @param {{ onDrive: () => void, onVehicle: (dir?: number) => string, onMap: (dir?: number) => string, onOptions: () => void,
 *           vehicleName: () => string, mapName: () => string }} h
 */
export function createTitleScreen(h) {
  const el = document.createElement('div');
  el.id = 'psx-title';
  el.innerHTML = `
    <div class="tt-logo"><span class="tt-psx">PSX</span><span class="tt-name">PROVING GROUND</span></div>
    <div class="tt-now"><span class="tt-car"></span><span class="tt-map"></span></div>
    <div class="tt-row">
      <button class="tt-btn tt-main" data-k="drive" aria-label="Drive">${icon('drive')}<span class="tt-tip">Drive</span></button>
      <button class="tt-btn" data-k="vehicle" aria-label="Vehicle">${icon('vehicle')}<span class="tt-tip">Vehicle</span></button>
      <button class="tt-btn" data-k="map" aria-label="Map">${icon('map')}<span class="tt-tip">Map</span></button>
      <button class="tt-btn" data-k="options" aria-label="Options">${icon('options')}<span class="tt-tip">Options</span></button>
    </div>`;
  document.body.appendChild(el);
  document.body.classList.add('psx-title');

  const car = el.querySelector('.tt-car');
  const map = el.querySelector('.tt-map');
  const refresh = () => { car.textContent = h.vehicleName(); map.textContent = h.mapName(); };
  refresh();

  const state = { open: true };
  function close() {
    if (!state.open) return;
    state.open = false;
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
  el.querySelectorAll('.tt-btn').forEach((b) => b.addEventListener('click', () => run[b.getAttribute('data-k')]()));

  // keyboard: arrows pick vehicle/map, Enter or Space drives; no key reaches the game while open
  let startKey = '';
  function onKey(e) {
    if (!state.open) {
      if (e.repeat && e.code === startKey) { e.preventDefault(); e.stopImmediatePropagation(); return; }
      window.removeEventListener('keydown', onKey, true); // first fresh key after the title: hand over
      return;
    }
    if (e.code === 'Enter' || e.code === 'Space') { startKey = e.code; close(); }
    else if (e.code === 'ArrowLeft' || e.code === 'ArrowRight') run.vehicle(e.code === 'ArrowLeft' ? -1 : 1);
    else if (e.code === 'ArrowUp' || e.code === 'ArrowDown') run.map(e.code === 'ArrowUp' ? -1 : 1);
    else { e.stopImmediatePropagation(); return; } // game never sees it; browser keys (F5, Ctrl+R) still work
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  window.addEventListener('keydown', onKey, true);
  state.close = close;
  return state;
}
