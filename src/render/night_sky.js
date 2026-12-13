import * as THREE from 'three';

// The night sky over the city: a field of stars and a pixel moon with a soft halo. They live on a
// shell just inside the far plane that travels with the camera, are hidden by buildings like the
// rest of the scene, ignore the fog, and fade in with the dark (and out again under rain clouds).

const STARS = 700;
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];

/** How much of the night sky shows: 0 by day and in golden hour, 1 on a clear night. */
export function nightSkyLevel(dayT, rain) {
  const t = Math.min(1, Math.max(0, (dayT - 0.6) / 0.35));
  return t * t * (3 - 2 * t) * (1 - Math.min(1, Math.max(0, rain || 0)) * 0.95);
}

/**
 * Directions to the stars, the same sky every night: spread over the dome, thinning toward the
 * horizon where the city's glow and haze would hide them, each with a brightness.
 * @returns {{x:number,y:number,z:number,b:number}[]}
 */
export function starField(n, seed) {
  let s = seed >>> 0;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const out = [];
  while (out.length < n) {
    const y = 0.08 + rnd() * 0.92, a = rnd() * Math.PI * 2, r = Math.sqrt(1 - y * y);
    if (rnd() > 0.35 + 0.65 * y) continue; // fewer low down
    const m = rnd();
    out.push({ x: Math.cos(a) * r, y, z: Math.sin(a) * r, b: m < 0.06 ? 1 : m < 0.3 ? 0.7 : 0.42 });
  }
  return out;
}

/** Where the moon stands: high in the south-east, as the night light comes from (0 east, PI west). */
export function moonDir(az) {
  const el = 0.62, c = Math.cos(el);
  return { x: Math.cos(az) * c, y: Math.sin(el), z: Math.sin(az) * c };
}

function moonTexture() {
  const W = 32, data = new Uint8Array(W * W * 4);
  const craters = [[0.32, 0.36, 0.12], [0.6, 0.58, 0.16], [0.42, 0.7, 0.08], [0.68, 0.3, 0.07]];
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const u = (x + 0.5) / W, v = (y + 0.5) / W, dx = u - 0.5, dy = v - 0.5, d = Math.hypot(dx, dy);
    const i = (y * W + x) * 4;
    if (d > 0.47) { data[i + 3] = 0; continue; }
    let k = 0.92 - d * 0.35 + (dx - dy) * 0.18; // lit a little more on one side
    for (const [cx, cy, cr] of craters) if (Math.hypot(u - cx, v - cy) < cr) k -= 0.16;
    k = Math.floor(Math.min(1, Math.max(0, k)) * 6 + BAYER[(y % 4) * 4 + (x % 4)] / 16) / 6; // dithered steps
    data[i] = Math.round(255 * Math.min(1, k * 1.02)); data[i + 1] = Math.round(255 * Math.min(1, k)); data[i + 2] = Math.round(255 * Math.min(1, k * 0.9 + 0.08));
    data[i + 3] = 255;
  }
  const t = new THREE.DataTexture(data, W, W, THREE.RGBAFormat);
  t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.needsUpdate = true;
  return t;
}

function haloTexture() {
  const W = 32, data = new Uint8Array(W * W * 4);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const d = Math.hypot((x + 0.5) / W - 0.5, (y + 0.5) / W - 0.5) * 2;
    const a = Math.max(0, 1 - d) ** 2;
    const k = Math.floor(a * 5 + BAYER[(y % 4) * 4 + (x % 4)] / 16) / 5;
    const i = (y * W + x) * 4;
    data[i] = 150; data[i + 1] = 170; data[i + 2] = 210; data[i + 3] = Math.round(255 * k);
  }
  const t = new THREE.DataTexture(data, W, W, THREE.RGBAFormat);
  t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.needsUpdate = true;
  return t;
}

/**
 * @param {THREE.Scene} scene
 * @returns {{update:(camera:THREE.PerspectiveCamera, sky:{dayT:number, rain:number, moonAz:number}) => number, dispose:() => void, group:THREE.Group}}
 */
export function createNightSky(scene) {
  const group = new THREE.Group();
  group.name = 'night-sky';
  const field = starField(STARS, 20240611);
  const pos = new Float32Array(STARS * 3), col = new Float32Array(STARS * 3);
  field.forEach((st, i) => {
    pos[i * 3] = st.x; pos[i * 3 + 1] = st.y; pos[i * 3 + 2] = st.z;
    const warm = i % 7 === 0 ? 0.08 : i % 5 === 0 ? -0.06 : 0; // a few faintly warm or blue
    col[i * 3] = st.b * (1 + warm); col[i * 3 + 1] = st.b; col[i * 3 + 2] = st.b * (1 - warm);
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const starMat = new THREE.PointsMaterial({ size: 2, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0, depthWrite: false, fog: false });
  const stars = new THREE.Points(geo, starMat);
  stars.frustumCulled = false; stars.renderOrder = -2; stars.name = 'stars';
  group.add(stars);

  const moonMat = new THREE.MeshBasicMaterial({ map: moonTexture(), transparent: true, opacity: 0, depthWrite: false, fog: false });
  const moon = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), moonMat);
  moon.frustumCulled = false; moon.renderOrder = -1; moon.name = 'moon';
  const haloMat = new THREE.MeshBasicMaterial({ map: haloTexture(), transparent: true, opacity: 0, depthWrite: false, fog: false, blending: THREE.AdditiveBlending });
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), haloMat);
  halo.frustumCulled = false; halo.renderOrder = -1; halo.name = 'moon-halo';
  group.add(halo, moon);
  group.visible = false;
  if (scene) scene.add(group);

  const twinkle = new Float32Array(STARS);
  let t = 0;
  return {
    group,
    update(camera, sky) {
      const k = nightSkyLevel(sky.dayT, sky.rain);
      group.visible = k > 0.01;
      if (!group.visible) return k;
      t += 1 / 60;
      const R = (camera.far || 240) * 0.9;
      group.position.copy(camera.position);
      stars.scale.setScalar(R);
      starMat.opacity = k;
      // a handful of stars twinkle at a time (steps, not a smooth shimmer)
      if (Math.floor(t * 8) !== Math.floor((t - 1 / 60) * 8)) {
        const c = geo.attributes.color;
        for (let n = 0; n < 12; n++) {
          const i = Math.floor(((t * 977 + n * 131) % 1) * STARS);
          twinkle[i] = twinkle[i] ? 0 : 1;
          const b = field[i].b * (twinkle[i] ? 0.55 : 1);
          c.setXYZ(i, b, b, b);
        }
        c.needsUpdate = true;
      }
      const d = moonDir(sky.moonAz);
      moon.position.set(d.x * R * 0.96, d.y * R * 0.96, d.z * R * 0.96);
      halo.position.copy(moon.position);
      moon.scale.setScalar(R * 0.085); halo.scale.setScalar(R * 0.3);
      moon.lookAt(camera.position); halo.lookAt(camera.position);
      moonMat.opacity = Math.min(1, k * 1.1);
      haloMat.opacity = k * 0.55;
      return k;
    },
    dispose() {
      if (scene) scene.remove(group);
      geo.dispose(); starMat.dispose(); moonMat.map.dispose(); moonMat.dispose(); haloMat.map.dispose(); haloMat.dispose();
      moon.geometry.dispose(); halo.geometry.dispose();
    },
  };
}
