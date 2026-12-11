import { describe, it, expect } from 'vitest';
import { liftOverCar } from '../src/shared/camera.js';

describe('chase camera pulled in by a wall', () => {
  const pivot = { x: 0, y: 1, z: 0 };

  it('rises above the roof when pulled closer than the car', () => {
    const cam = { x: 0, y: 1.2, z: 1.0 }; // 1 m behind the pivot: inside a 4.6 m sedan
    liftOverCar(pivot.x, pivot.y, pivot.z, cam, 2.28 + 1.2);
    expect(cam.y).toBeGreaterThan(pivot.y + 0.68 + 1.0); // well clear of the roof (halfHeight 0.68)
    expect(cam.z).toBe(1.0); // horizontal position untouched
  });

  it('leaves a camera at normal chase distance alone', () => {
    const cam = { x: 0, y: 2.4, z: 6.2 };
    liftOverCar(pivot.x, pivot.y, pivot.z, cam, 3.48);
    expect(cam.y).toBe(2.4);
  });

  it('never lowers a camera that is already high', () => {
    const cam = { x: 0, y: 9, z: 0.5 };
    liftOverCar(pivot.x, pivot.y, pivot.z, cam, 3.48);
    expect(cam.y).toBe(9);
  });
});
