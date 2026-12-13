import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { nightSkyLevel, starField, moonDir, createNightSky } from '../src/render/night_sky.js';

describe('night sky', () => {
  it('shows only after dusk, and barely under rain clouds', () => {
    expect(nightSkyLevel(0, 0)).toBe(0);
    expect(nightSkyLevel(0.5, 0)).toBe(0);
    expect(nightSkyLevel(1, 0)).toBe(1);
    expect(nightSkyLevel(0.8, 0)).toBeGreaterThan(0.2);
    expect(nightSkyLevel(1, 1)).toBeLessThan(0.1);
  });

  it('is the same sky every night, above the horizon and thinner low down', () => {
    const a = starField(500, 7), b = starField(500, 7);
    expect(a).toEqual(b);
    expect(a.every((s) => s.y > 0 && Math.abs(Math.hypot(s.x, s.y, s.z) - 1) < 1e-9)).toBe(true);
    const low = a.filter((s) => s.y < 0.3).length, high = a.filter((s) => s.y > 0.7).length;
    expect(low).toBeLessThan(high);
  });

  it('puts the moon up in the sky and follows the camera', () => {
    const d = moonDir(Math.PI * 0.35);
    expect(d.y).toBeGreaterThan(0.5);
    const scene = new THREE.Scene(), cam = new THREE.PerspectiveCamera(58, 1, 0.35, 400);
    cam.position.set(100, 5, -40);
    const sky = createNightSky(scene);
    expect(sky.update(cam, { dayT: 0, rain: 0, moonAz: 1 })).toBe(0);
    expect(sky.group.visible).toBe(false);
    sky.update(cam, { dayT: 1, rain: 0, moonAz: 1 });
    expect(sky.group.visible).toBe(true);
    expect(sky.group.position.x).toBe(100);
    const moon = sky.group.getObjectByName('moon');
    expect(moon.position.length()).toBeLessThan(400); // inside the far plane
    expect(moon.position.y).toBeGreaterThan(100);
    sky.dispose();
    expect(scene.children.length).toBe(0);
  });
});
