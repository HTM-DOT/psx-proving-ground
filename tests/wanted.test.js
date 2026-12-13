import { describe, it, expect } from 'vitest';
import { rammedCop, createWanted, CALL_DELAY, LOSE_BASE, LOSE_PER_STAR, BUST_SEC } from '../src/game/wanted.js';

const DT = 1 / 30;
const run = (w, secs, s) => { const evs = []; for (let t = 0; t < secs; t += DT) { const e = w.update(DT, s); if (e) evs.push(e); } return evs; };
const away = { x: 500, z: 0, speed: 20, onFoot: false, police: [] };

describe('wanted level', () => {
  it('a stolen car is reported after a delay, running someone over at once', () => {
    const w = createWanted();
    w.report('theft', 0, 0);
    expect(run(w, CALL_DELAY - 0.5, away)).toEqual([]);
    expect(run(w, 1, away)).toEqual([{ type: 'up', level: 1 }]);
    w.report('hit', 0, 0);
    expect(w.level()).toBe(2);
    expect(run(w, DT, away)).toEqual([{ type: 'up', level: 2 }]);
    w.report('hit', 0, 0); w.report('copHit', 0, 0);
    expect(w.level()).toBe(3); // three stars at most
  });
  it('is lost after long enough out of the police sight, kept while they are close', () => {
    const w = createWanted();
    w.report('hit', 0, 0);
    const seen = { ...away, police: [{ x: 530, z: 0 }] };
    expect(run(w, 60, seen).filter((e) => e.type !== 'up')).toEqual([]);
    expect(w.level()).toBe(1);
    // waiting where they last saw you is no escape
    expect(run(w, 60, { ...away, police: [{ x: 800, z: 0 }] }).filter((e) => e.type === 'lost')).toEqual([]);
    const evs = run(w, LOSE_BASE + LOSE_PER_STAR + 1, { ...away, x: 700, police: [{ x: 1000, z: 0 }] });
    expect(evs).toEqual([{ type: 'lost', level: 0 }]);
    expect(w.level()).toBe(0);
  });
  it('busts a player who stops next to a police car', () => {
    const w = createWanted();
    w.report('hit', 0, 0);
    const stopped = { x: 0, z: 0, speed: 0.5, onFoot: false, police: [{ x: 4, z: 0 }] };
    expect(run(w, BUST_SEC - 0.5, stopped).filter((e) => e.type === 'busted')).toEqual([]);
    expect(run(w, 1, stopped)).toEqual([{ type: 'busted', level: 0 }]);
    // driving past at speed is no arrest
    w.report('hit', 0, 0);
    expect(run(w, 5, { ...stopped, speed: 12 }).filter((e) => e.type === 'busted')).toEqual([]);
  });
});

describe('ramming the police', () => {
  const cop = { pos: { x: 5, z: 0 }, vel: { x: 0, z: 0 } };
  const hit = { isCarToCar: true, speedMs: 9, worldPoint: { x: 3, z: 0 } };
  it('driving into a police car counts, being rammed by one does not', () => {
    expect(rammedCop(hit, { pos: { x: 0, z: 0 }, vel: { x: 12, z: 0 } }, [cop])).toBe(cop);
    const chaser = { pos: { x: 5, z: 0 }, vel: { x: -14, z: 0 } };
    expect(rammedCop(hit, { pos: { x: 0, z: 0 }, vel: { x: 1, z: 0 } }, [chaser])).toBe(null);
    expect(rammedCop({ ...hit, isCarToCar: false }, { pos: { x: 0, z: 0 }, vel: { x: 12, z: 0 } }, [cop])).toBe(null);
    // head on, both going hard: the player drove into it too
    expect(rammedCop(hit, { pos: { x: 0, z: 0 }, vel: { x: 13, z: 0 } }, [{ pos: { x: 5, z: 0 }, vel: { x: -20, z: 0 } }])).not.toBe(null);
    expect(rammedCop({ ...hit, worldPoint: { x: 40, z: 0 } }, { pos: { x: 0, z: 0 }, vel: { x: 12, z: 0 } }, [cop])).toBe(null);
  });

  it('each ram raises the wanted level, up to the top', () => {
    const w = createWanted();
    w.report('copHit', 0, 0);
    expect(w.level()).toBe(1);
    w.report('copHit', 0, 0); w.report('copHit', 0, 0); w.report('copHit', 0, 0);
    expect(w.level()).toBe(3);
  });
});
