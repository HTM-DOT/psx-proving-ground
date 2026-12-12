// Deterministic scenarios run against the original modules (tools/capture-golden.mjs)
// and against the split modules (tests/golden.test.js). Same code both times, so any
// difference in output means the split changed behavior.

const plain = (v) => JSON.parse(JSON.stringify(v));

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GRID = [];
for (let i = 0; i <= 10; i++) for (let j = 0; j <= 10; j++) GRID.push([-130 + i * 26, -130 + j * 26]);

/**
 * @param {{ProvingGround:any, PSXMapsRegistry:any, VehiclePhysics:any}} api
 * @param {(what:string, err:Error)=>void} onSkip
 * @param {(fn:()=>number)=>void} setRandom  replaces Math.random where the modules run
 */
export function scenarios(api, onSkip, setRandom) {
  const out = { ground: [], maps: [], physics: [] };

  for (const [x, z] of GRID) out.ground.push({ input: [x, z], output: plain(api.ProvingGround.getGroundInfo(x, z)) });

  for (const m of api.PSXMapsRegistry.MAP_LIST) {
    try {
      setRandom(mulberry32(7));
      const built = api.PSXMapsRegistry.buildMap(m.id, null, null);
      const owner = built && (typeof built.getGroundInfo === 'function' ? built : built.track);
      if (!owner || typeof owner.getGroundInfo !== 'function') throw new Error('no getGroundInfo on built map');
      for (const [x, z] of GRID) out.maps.push({ input: [m.id, x, z], output: plain(owner.getGroundInfo(x, z)) });
    } catch (err) {
      onSkip(`map ${m.id}`, err);
    }
  }

  const drives = {
    rest: () => ({ throttle: 0, brake: 0, steer: 0, handbrake: 0 }),
    drive: (i) => ({ throttle: 1, brake: 0, steer: i < 300 ? 0 : 0.5, handbrake: 0 }),
  };
  for (const [name, ctrl] of Object.entries(drives)) {
    try {
      setRandom(mulberry32(42));
      const sim = new api.VehiclePhysics.VehicleSim('sedan90', {});
      sim.reset();
      for (let i = 1; i <= 600; i++) {
        sim.step(1 / 60, ctrl(i), api.ProvingGround, []);
        if (i % 100 === 0) out.physics.push({ input: [name, i], output: plain({ pos: sim.pos, vel: sim.vel, rpm: sim.rpm, gear: sim.gear }) });
      }
    } catch (err) {
      onSkip(`physics ${name}`, err);
    }
  }
  return out;
}
