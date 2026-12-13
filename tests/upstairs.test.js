import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { createOpenMaterials, paintSkyline } from '../src/world/open/materials.js';
import { streetscape } from '../src/world/open/streetscape.js';
import { buildInterior, seatOccupants } from '../src/world/open/interiors.js';
import { createOnFoot } from '../src/game/on_foot.js';
import { residentsNear } from '../src/world/open/people.js';

const region = generateRegion(1234, 'low');
const mats = createOpenMaterials(null);
const doors = streetscape(region).doors;
const isLobby = (d) => d.use !== 'shop' && !(d.use === 'home' && d.building.kind === 'house');
const flatDoor = doors.find((d) => isLobby(d) && d.use !== 'offices');
const officeDoor = doors.find((d) => d.use === 'offices');
const gy = (d) => region.ground.sampleHeight(d.x, d.z);
const res = (id, why) => ({ res: { id }, why, look: id });

describe('lifts and the floors upstairs', () => {
  it('a lobby has lift doors to press for, each with a spot to step out on', () => {
    const I = buildInterior(flatDoor, mats, gy(flatDoor));
    expect(I.kind).toBe('lobby');
    expect(I.lifts.length).toBe(2);
    for (const l of I.lifts) {
      // the spot out of the lift is a step further into the room than the button, still inside
      expect(Math.hypot(l.out.x - l.x, l.out.z - l.z)).toBeCloseTo(0.5, 3);
      const F = createOnFoot();
      F.state.active = true;
      Object.assign(F.state.pos, { x: l.out.x, y: I.floorY, z: l.out.z });
      F.state.yaw = l.out.yaw;
      F.step(1 / 60, { x: 0, z: 0, run: false }, I, []);
      expect(Math.hypot(F.state.pos.x - l.out.x, F.state.pos.z - l.out.z)).toBeLessThan(0.01);
    }
    I.dispose();
  });

  it('an apartment block opens onto a flat upstairs, with rooms, beds and a view of the city', () => {
    const I = buildInterior(flatDoor, mats, gy(flatDoor), { floor: 5, floors: 8 });
    expect(I.kind).toBe('flat');
    expect(I.label).toBe('APARTMENT - FLOOR 5');
    expect(I.lifts.length).toBe(0); // the way down is the exit, at the lift
    expect(I.spots.some((s) => s.kind === 'bed')).toBe(true);
    expect(I.spots.some((s) => s.kind === 'sofa')).toBe(true);
    expect(I.group.children.some((m) => m.name === 'view')).toBe(true);
    expect(I.group.children.some((m) => m.name === 'exit-door')).toBe(false);
    // the people who live there sleep in the beds at night and sit about in the day
    const night = seatOccupants(I, [res(1, 'home'), res(2, 'home')], 2 * 60);
    expect(night.every((o) => o.asleep && (o.spot.kind === 'bed' || o.spot.kind === 'sofa'))).toBe(true);
    const day = seatOccupants(I, [res(1, 'home')], 18 * 60);
    expect(day.length).toBe(1);
    expect(day[0].asleep).toBe(false);
    I.dispose();
  });

  it('an office block opens onto a floor of desks with glass all round', () => {
    const I = buildInterior(officeDoor, mats, gy(officeDoor), { floor: 9, floors: 12 });
    expect(I.kind).toBe('office');
    expect(I.label).toBe('OFFICES - FLOOR 9');
    const desks = I.spots.filter((s) => s.kind === 'desk');
    expect(desks.length).toBeGreaterThanOrEqual(2);
    expect(I.spots.some((s) => s.kind === 'stand')).toBe(true);
    expect(I.group.children.some((m) => m.name === 'view')).toBe(true);
    // staff sit at desks, a visitor stands
    const placed = seatOccupants(I, [res(4, 'work'), res(5, 'work'), res(6, 'errand')], 11 * 60);
    expect(placed.filter((o) => o.spot.kind === 'desk').length).toBe(2);
    expect(placed.find((o) => o.who.res.id === 6).spot.kind).toBe('stand');
    // the walker can arrive and walk around without leaving the floor
    const F = createOnFoot();
    F.state.active = true;
    Object.assign(F.state.pos, { x: I.spawn.x, y: I.floorY, z: I.spawn.z });
    F.state.yaw = I.spawn.yaw;
    for (let k = 0; k < 400; k++) F.step(1 / 60, { x: -Math.sin(I.spawn.yaw + k * 0.02), z: -Math.cos(I.spawn.yaw + k * 0.02), run: true }, I, []);
    const lx = (F.state.pos.x - I.centre.x) * Math.cos(I.yaw) - (F.state.pos.z - I.centre.z) * Math.sin(I.yaw);
    const lz = (F.state.pos.x - I.centre.x) * Math.sin(I.yaw) + (F.state.pos.z - I.centre.z) * Math.cos(I.yaw);
    expect(Math.abs(lx)).toBeLessThan(I.size.W);
    expect(Math.abs(lz)).toBeLessThan(I.size.D);
    I.dispose();
  });

  it('a different floor of the same block is laid out differently', () => {
    const a = buildInterior(officeDoor, mats, gy(officeDoor), { floor: 3, floors: 12 });
    const b = buildInterior(officeDoor, mats, gy(officeDoor), { floor: 4, floors: 12 });
    const view = (I) => Array.from(I.group.children.find((m) => m.name === 'view').geometry.getAttribute('uv').array);
    // the same walls, but the city out of the window is another stretch, and higher floors see more sky
    expect(a.label).not.toBe(b.label);
    expect(view(a)).not.toEqual(view(b));
    const minV = (I) => Math.min(...view(I).filter((_, i) => i % 2 === 1));
    expect(minV(b)).toBeGreaterThan(minV(a));
    a.dispose(); b.dispose();
  });

  it('the skyline wraps round and has sky above roofs, and lit windows at night', () => {
    const day = paintSkyline(false), night = paintSkyline(true);
    const px = (img, x, y) => { const i = (y * img.w + x) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };
    const lum = (c) => c[0] + c[1] + c[2];
    // the top row is sky (bright by day, dark at night); the bottom row is roofs, darker than the sky
    expect(lum(px(day, 10, 0))).toBeGreaterThan(lum(px(day, 10, day.h - 1)));
    expect(lum(px(night, 10, 0))).toBeLessThan(150);
    // the left and right edges are close, so the view runs on from pane to pane
    let diff = 0;
    for (let y = 0; y < day.h; y++) diff += Math.abs(lum(px(day, 0, y)) - lum(px(day, day.w - 1, y)));
    expect(diff / day.h).toBeLessThan(160);
    // some windows are lit at night: warm pixels in the tower band
    let warm = 0;
    for (let y = 60; y < 120; y++) for (let x = 0; x < night.w; x++) { const c = px(night, x, y); if (c[0] > 180 && c[1] > 130) warm++; }
    expect(warm).toBeGreaterThan(80);
  });

  it('everyone in a big block is their own person: no two residents share an id', () => {
    // a tower can house 64; their ids must not run on into the next door's
    const list = residentsNear(region, 0, 0, 440, new Map());
    expect(list.length).toBeGreaterThan(1000);
    expect(new Set(list.map((r) => r.id)).size).toBe(list.length);
  });
});
