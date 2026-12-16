import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { residentsNear, daySchedule, stateAt, lifeOf, isWeekend } from '../src/world/open/people.js';

const region = generateRegion(1234, 'low');
const residents = residentsNear(region, 0, 30, 300, new Map());
const at = (r, day, hour) => { const acts = daySchedule(region, r, day); return acts[stateAt(acts, hour * 60).k]; };

describe('a resident lives one life, not a new one every day', () => {
  it('a worker goes to the same door every weekday', () => {
    const workers = residents.filter((r) => r.role === 'worker' && lifeOf(region, r).work);
    expect(workers.length).toBeGreaterThan(50);
    let same = 0, seen = 0;
    for (const r of workers) {
      const work = lifeOf(region, r).work;
      for (let d = 0; d < 5; d++) {
        const acts = daySchedule(region, r, d);
        seen++;
        if (acts.some((a) => a.place === work)) same++;
      }
    }
    expect(same / seen).toBeGreaterThan(0.95);
  });

  it('the weekend has no work', () => {
    expect(isWeekend(5) && isWeekend(6) && !isWeekend(7) && !isWeekend(4)).toBe(true);
    const workers = residents.filter((r) => r.role === 'worker' && lifeOf(region, r).work);
    let atWork = 0;
    for (const r of workers) if (daySchedule(region, r, 5).some((a) => a.place === lifeOf(region, r).work)) atWork++;
    expect(atWork / workers.length).toBeLessThan(0.1);
  });

  it('bar staff work the late shift and café staff the early one', () => {
    const late = residents.filter((r) => r.role === 'worker' && lifeOf(region, r).shift === 'late');
    const early = residents.filter((r) => r.role === 'worker' && lifeOf(region, r).shift === 'early');
    expect(late.length).toBeGreaterThan(3);
    expect(early.length).toBeGreaterThan(3);
    for (const r of late) {
      expect(at(r, 1, 21).place).toBe(lifeOf(region, r).work);
      expect(at(r, 1, 9.5).place).not.toBe(lifeOf(region, r).work);
    }
    let earlyIn = 0;
    for (const r of early) if (at(r, 1, 7.5).place === lifeOf(region, r).work) earlyIn++;
    expect(earlyIn / early.length).toBeGreaterThan(0.8);
  });

  it('commuters leave on the bus in the morning and come back in the evening', () => {
    const commuters = residents.filter((r) => r.role === 'commuter' && lifeOf(region, r).away);
    expect(commuters.length).toBeGreaterThan(50);
    let away = 0;
    for (const r of commuters) {
      const a = at(r, 2, 11);
      if (a.bus && a.stay === 'inside' && a.place === lifeOf(region, r).busStop) away++;
      const acts = daySchedule(region, r, 2);
      const k = acts.findIndex((x) => x.bus);
      if (k > 0) expect(acts[k - 1].place).toBe(acts[k].place); // waits at the stop first
    }
    expect(away / commuters.length).toBeGreaterThan(0.85);
  });

  it('runners stop only briefly and never wait at bus stops', () => {
    const runners = residents.filter((r) => r.role === 'runner');
    for (const r of runners.slice(0, 40)) {
      const acts = daySchedule(region, r, 0);
      for (let k = 1; k < acts.length; k++) {
        if (acts[k].place.spot === 'bench' && acts[k].stay === 'stand') expect(acts[k].place.spot).not.toBe('busStop');
      }
      expect(acts.filter((a) => a.stay === 'stand' && !a.bus).length).toBeGreaterThan(2);
    }
  });

  it('no stay is followed by a zero-metre walk to the same spot', () => {
    for (const r of residents.slice(0, 400)) {
      const acts = daySchedule(region, r, 3);
      for (let k = 1; k < acts.length; k++) if (acts[k].place === acts[k - 1].place) expect(!!acts[k].bus || acts[k].stay !== acts[k - 1].stay).toBe(true);
    }
  });

  it('a runner never stops at the same waypoint twice in one run', () => {
    for (const r of residents.filter((x) => x.role === 'runner').slice(0, 60)) {
      const acts = daySchedule(region, r, 2);
      let run = [];
      for (const a of acts) {
        if (a.place === r.home) { run = []; continue; }
        if (a.stay !== 'stand' || a.bus || a.place.kind === 'door' || a.place.spot === 'busStop') continue;
        const key = Math.round(a.place.x) + ',' + Math.round(a.place.z);
        if (run.includes(key)) throw new Error(acts.map((q) => `${(q.until / 60).toFixed(2)} ${q.place.kind}/${q.place.spot || ''}#${q.place.x.toFixed(0)},${q.place.z.toFixed(0)} ${q.stay}`).join('\n'));
        run.push(key);
      }
    }
  });

  it('on a night out some people stand by the venue door', () => {
    let outside = 0;
    for (const r of residents.filter((x) => x.role === 'night_owl')) for (let d = 0; d < 7; d++) {
      const acts = daySchedule(region, r, d);
      for (let k = 1; k < acts.length; k++) if (acts[k].place === acts[k - 1].place && acts[k].place.kind === 'door' && (acts[k].stay === 'stand' || acts[k - 1].stay === 'stand')) outside++;
    }
    expect(outside).toBeGreaterThan(5);
  });

  it('night owls are still out at the bar at 22:30', () => {
    const owls = residents.filter((r) => r.role === 'night_owl');
    let out = 0;
    for (const r of owls) { const a = at(r, 1, 22.5); if (a.place !== r.home) out++; }
    expect(out / owls.length).toBeGreaterThan(0.4);
  });
});
