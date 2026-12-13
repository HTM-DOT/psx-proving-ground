import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { createCarLights, beamAt, tailAt, BEAM_LEN } from '../src/render/car_lights.js';

const flat = () => 0;

describe('headlights on the road', () => {
  it('the beam is brightest a few metres out, dark at its far end and spreads as it goes', () => {
    expect(beamAt(0.5, 0.01)).toBeLessThan(beamAt(0.5, 0.3));
    expect(beamAt(0.5, 0.3)).toBeGreaterThan(0.6);
    expect(beamAt(0.12, 0.05)).toBe(0); // no wider than the lamps at the bumper
    expect(beamAt(0.5, 0.99)).toBeLessThan(0.02);
    // near the car the light is two lamps wide, further out it fills the lane
    const width = (v) => { let w = 0; for (let u = 0; u <= 1; u += 0.01) if (beamAt(u, v) > 0.05) w++; return w; };
    expect(width(0.6)).toBeGreaterThan(width(0.1));
    expect(beamAt(0, 0.1)).toBe(0); // nothing spills out at the sides
    expect(tailAt(0.5, 0.5)).toBe(1);
    expect(tailAt(0, 0)).toBe(0);
  });

  it('every car gets a beam ahead and a red glow behind at night, none by day', () => {
    const scene = new THREE.Scene(), L = createCarLights(scene);
    const cars = [{ x: 0, z: 0, yaw: 0, hl: 2.2 }, { x: 10, z: 5, yaw: 1, hl: 2.6, beam: 0.5 }];
    L.update(cars, 0, flat);
    expect(L.beams.count).toBe(0);
    expect(L.beams.visible).toBe(false);
    L.update(cars, 1, flat);
    expect(L.beams.count).toBe(2);
    expect(L.tails.count).toBe(2);
    // the first car faces -z (yaw 0): its beam runs out in front of it, the glow lies behind
    const box = (mesh, i) => {
      const m = new THREE.Matrix4(); mesh.getMatrixAt(i, m);
      const g = mesh.geometry.clone(); g.applyMatrix4(m); g.computeBoundingBox(); return g.boundingBox;
    };
    const b = box(L.beams, 0), t = box(L.tails, 0);
    expect(b.max.z).toBeLessThanOrEqual(-2.0);
    expect(b.min.z).toBeLessThan(-BEAM_LEN);
    expect(t.min.z).toBeGreaterThanOrEqual(1.5);
    expect(b.max.y).toBeLessThan(0.2); // on the road, not floating
    // a car with one lamp out throws a shorter beam
    const scaleZ = (i) => { const m = new THREE.Matrix4(), p = new THREE.Vector3(), q = new THREE.Quaternion(), s = new THREE.Vector3(); L.beams.getMatrixAt(i, m); m.decompose(p, q, s); return s.z; };
    expect(scaleZ(1)).toBeLessThan(scaleZ(0));
  });

  it('follows the slope of the road and leaves out a car in the air', () => {
    const scene = new THREE.Scene(), L = createCarLights(scene);
    const hill = (x, z) => -z * 0.1; // climbing ahead of a car facing -z
    L.update([{ x: 0, z: 0, y: 0.7, yaw: 0, hl: 2.2 }, { x: 30, z: 0, y: 5, yaw: 0, hl: 2.2 }], 1, hill);
    expect(L.beams.count).toBe(1);
    const m = new THREE.Matrix4(); L.beams.getMatrixAt(0, m);
    const g = L.beams.geometry.clone(); g.applyMatrix4(m); g.computeBoundingBox();
    const far = g.boundingBox.max.y, near = 2.05 * 0.1;
    expect(far).toBeGreaterThan(near + 1.2); // the far end lies up the hill
    L.dispose();
  });
});
