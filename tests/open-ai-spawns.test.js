import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { buildOpenWorldMap } from '../src/world/open/open_world_map.js';
import AIFleet from '../src/game/ai_fleet.js';

const region = generateRegion(1234, 'high');

describe('AI and survival spawns on the open map', () => {
  const track = buildOpenWorldMap(null, null, { seed: 1234, detail: 'high', region });
  it('gives each AI index a point 150-400 m from where the player is', () => {
    track.update(1500, -800, 0, 0.016);
    for (let i = 0; i < 4; i++) {
      const p = AIFleet.getSpawnForIndex(track, i);
      const d = Math.hypot(p.x - 1500, p.z - -800);
      expect(d).toBeGreaterThanOrEqual(150);
      expect(d).toBeLessThanOrEqual(400);
    }
  });
  it('spawns a survival wave within 450 m even right before the 100 m refresh', () => {
    track.update(1500, -800, 0, 0.016);
    track.update(1595, -800, 0, 0.016); // moved 95 m: no automatic refresh yet
    track.refreshSpawns(1595, -800);    // what main.js does before a wave
    for (let i = 0; i < 4; i++) {
      const p = AIFleet.getSpawnForIndex(track, i);
      expect(Math.hypot(p.x - 1595, p.z - -800)).toBeLessThanOrEqual(400);
    }
  });
});
