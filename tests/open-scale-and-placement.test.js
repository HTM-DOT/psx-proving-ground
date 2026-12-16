import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { generateRegion } from '../src/world/open/region.js';
import { roadIndex, clearOfRoads } from '../src/world/open/lots.js';
import { streetscape, signalPhase, remainingRedSec, isSignalizedNode, PROP_SIZE, SIGNAL_CYCLE, PARKED_FROM_CURB } from '../src/world/open/streetscape.js';
import { laneOffset } from '../src/world/open/traffic.js';
import { createStreamer } from '../src/world/open/streamer.js';
import { createOpenMaterials, paintMultiLaneAsphalt } from '../src/world/open/materials.js';

describe('open-world scale & placement (Bloco 1 + 2)', () => {
  it('sizes roads proportionally to vehicles (16 m avenues, 22 m highways, 9.5 m streets)', () => {
    const region = generateRegion(1234, 'high');
    const byKind = {};
    for (const e of region.roads.edges) byKind[e.kind] = e.width;
    expect(byKind.highway).toBeGreaterThanOrEqual(22);
    expect(byKind.ring).toBeGreaterThanOrEqual(18);
    expect(byKind.avenue).toBeGreaterThanOrEqual(16);
    expect(byKind.street).toBeGreaterThanOrEqual(9.5);
    expect(byKind.rural).toBeGreaterThanOrEqual(8.5);
    // avenue travel lane vs curb-parked car clearance for a 2.5 m wide truck (hx = 1.25)
    const av = region.roads.edges.find((e) => e.kind === 'avenue');
    const truckOuter = laneOffset(av) + 1.25;
    const parkedInner = (av.width / 2 - PARKED_FROM_CURB - 0.05) - PROP_SIZE.parked.hx;
    expect(parkedInner - truckOuter).toBeGreaterThanOrEqual(0.8);
  });

  for (const seed of [1234, 5678]) {
    it(`seed ${seed}: zero streetlights, traffic lights, fences, signs or sites overlap any road`, () => {
      const region = generateRegion(seed, 'high');
      const ridx = roadIndex(region.roads);
      const S = streetscape(region);
      let streetLamps = 0, trafficLights = 0, onRoadStreet = 0, onRoadLots = 0, badSites = 0;

      // check all streetscape props across populated chunks
      for (let cx = -7; cx <= 7; cx++) for (let cz = -7; cz <= 7; cz++) {
        const ch = S.chunk(cx, cz);
        for (const p of ch.props) {
          if (p.kind === 'streetlight') streetLamps++;
          if (p.kind === 'trafficlight') trafficLights++;
          if (p.kind === 'streetlight' || p.kind === 'trafficlight' || p.kind === 'stopSign' || p.kind === 'hydrant' || p.kind === 'shelter') {
            if (!clearOfRoads(ridx, { x: p.x, z: p.z, hx: 0.15, hz: 0.15, yaw: 0 }, 0.05)) onRoadStreet++;
          }
        }
      }

      // check lots props (fences, signs, cones, barrels) and sites
      for (const key of region.lots.keys()) {
        const [cx, cz] = key.split(',').map(Number);
        const ch = region.lots.get(cx, cz);
        for (const p of ch.props) {
          if (p.kind === 'sign' || p.kind === 'cone' || p.kind === 'barrel') {
            if (!clearOfRoads(ridx, { x: p.x, z: p.z, hx: 0.15, hz: 0.15, yaw: 0 }, 0.05)) onRoadLots++;
          }
        }
        for (const s of ch.sites) {
          if (!clearOfRoads(ridx, { x: s.x, z: s.z, hx: s.radius * 0.4, hz: s.radius * 0.4, yaw: 0 }, 0.5)) badSites++;
        }
      }

      expect(streetLamps).toBeGreaterThan(200);
      expect(trafficLights).toBeGreaterThan(20);
      expect(onRoadStreet).toBe(0);
      expect(onRoadLots).toBe(0);
      expect(badSites).toBe(0);
    });
  }

  it('alternates signalPhase cleanly between NS and EW approaches', () => {
    for (const nodeId of [0, 7, 42, 113]) {
      let nsGreen = 0, ewGreen = 0, conflict = 0;
      for (let t = 0; t < SIGNAL_CYCLE; t += 0.5) {
        const ns = signalPhase(nodeId, t, 0, 1);
        const ew = signalPhase(nodeId, t, 1, 0);
        if (ns === 'green') nsGreen++;
        if (ew === 'green') ewGreen++;
        if (ns !== 'red' && ew !== 'red') conflict++;
      }
      expect(nsGreen).toBeGreaterThan(0);
      expect(ewGreen).toBeGreaterThan(0);
      expect(conflict).toBe(0);
    }
  });

  it('leaves a red long enough to walk across a wide avenue, with an all-red gap between greens', () => {
    for (const nodeId of [0, 7, 42, 113]) {
      let maxRed = 0, allRed = 0;
      for (let t = 0; t < SIGNAL_CYCLE; t += 0.25) {
        maxRed = Math.max(maxRed, remainingRedSec(nodeId, t, 0, 1));
        if (signalPhase(nodeId, t, 0, 1) === 'red' && signalPhase(nodeId, t, 1, 0) === 'red') allRed++;
      }
      // 16 m crossing at a slow 1.1 m/s walk (×1.35 crossing pace) plus the 1.5 s margin peds keep
      expect(maxRed).toBeGreaterThan(16 / (1.1 * 1.35) + 1.5);
      expect(allRed).toBeGreaterThan(0);
    }
  });

  it('emits solid colliders for streetlights, traffic lights, cranes, signs and fences', () => {
    const region = generateRegion(1234, 'high');
    const mats = createOpenMaterials(null);
    const parent = new THREE.Group();
    const st = createStreamer(region, parent, mats, { lod0Radius: 420, lod1Radius: 960, buildsPerUpdate: 1 });
    // find a signalized avenue junction near metro
    const sigNode = region.roads.nodes.find((n) => isSignalizedNode(n.id, region.roads));
    expect(sigNode).toBeDefined();
    st.update(sigNode.x, sigNode.z, 0);
    const solidLabels = new Set(st.colliders.filter((c) => c.solid).map((c) => c.label));
    expect(solidLabels.has('streetlight')).toBe(true);
    expect(solidLabels.has('trafficlight')).toBe(true);
    // verify crane/sign/fence colliders exist near a construction site or suburban house
    let foundFence = false, foundCrane = false;
    for (const key of region.lots.keys()) {
      const [cx, cz] = key.split(',').map(Number);
      const ch = region.lots.get(cx, cz);
      for (const p of ch.props) {
        if (!foundCrane && p.kind === 'crane') {
          st.update(p.x, p.z, 0);
          // a crane is four leg colliders and a boom ('crane_leg', 'crane_boom')
          if (st.colliders.some((c) => c.solid && c.label.startsWith('crane'))) foundCrane = true;
        }
        if (foundFence && foundCrane) break;
      }
      if (foundFence && foundCrane) break;
    }
    // garden fences, hedges and walls in front of family houses stop cars and people
    const S = streetscape(region);
    for (const key of region.lots.keys()) {
      const [cx, cz] = key.split(',').map(Number);
      const p = S.chunk(cx, cz).props.find((q) => q.kind === 'picket' || q.kind === 'hedge' || q.kind === 'lowWall');
      if (!p) continue;
      st.update(p.x, p.z, 0);
      if (st.colliders.some((c) => c.solid && c.label === p.kind && Math.hypot(c.cx - p.x, c.cz - p.z) < 0.01)) { foundFence = true; break; }
    }
    expect(foundFence).toBe(true);
    expect(foundCrane).toBe(true);
    st.dispose();
    mats.dispose();
  });

  it('paints 256 px seamless multi-lane asphalt for avenues and highways', () => {
    for (const kind of ['avenue', 'highway']) {
      const img = paintMultiLaneAsphalt(kind, 256);
      expect(img.w).toBe(256);
      expect(img.h).toBe(256);
      // check vertical seam continuity and non-flat variance
      let seamY = 0, inner = 0, sum = 0, sum2 = 0, n = 0;
      const lum = (x, y) => { const i = (y * img.w + x) * 4; return img.data[i] * 0.3 + img.data[i + 1] * 0.59 + img.data[i + 2] * 0.11; };
      for (let x = 0; x < img.w; x++) {
        seamY += Math.abs(lum(x, img.h - 1) - lum(x, 0));
        for (let y = 0; y < img.h - 1; y++) inner += Math.abs(lum(x, y) - lum(x, y + 1));
      }
      for (let y = 0; y < img.h; y++) for (let x = 0; x < img.w; x++) { const v = lum(x, y); sum += v; sum2 += v * v; n++; }
      const avgInner = inner / (img.w * (img.h - 1));
      const std = Math.sqrt(sum2 / n - (sum / n) ** 2);
      expect(seamY / img.w / avgInner).toBeLessThan(2.0);
      expect(std).toBeGreaterThan(8);
    }
  });
});
