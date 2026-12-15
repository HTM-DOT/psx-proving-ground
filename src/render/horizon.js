import * as THREE from 'three';
import { registry } from '../registry.js';
import { sharedSkyTop } from './volumetric_atmosphere.js';

// Distant scenery: a gradient sky dome plus a ring of silhouettes (hills, peaks, mesas, skyline)
// that follows the camera. Colors are re-derived from scene.fog every frame, so time of day,
// rain and thermal vision tint the horizon the same way they tint the world.

const RING_RADIUS = 200;   // base geometry radius; dynamically scaled to camera.far * 0.88
const DOME_RADIUS = 228;   // base geometry radius; dynamically scaled to camera.far * 0.94
// A40 / P74: 2048x256 silhouette canvas with smooth top/bottom alpha feathering (eliminates staircase jaggies & harsh Bayer cutoff)
const TEX_W = 2048;
const TEX_H = 256;
const BASE_W = 512, BASE_H = 64; // the grid the profiles and lit windows were designed at

// kind: 'hills' smooth, 'peaks' sharp ridges, 'mesa' flat tops, 'skyline' rectangles.
// height: ring height in metres; shade: how dark the layer is before haze (0 = fog color);
// optional tint (hex color) and fogMix (0..1) override per-layer silhouette coloring & haze blend.
export const HORIZON_STYLES = {
  proving:   { zenith: 0x6f93bd, layers: [{ kind: 'hills', seed: 11, height: 26, shade: 0.30 }, { kind: 'skyline', seed: 12, height: 14, shade: 0.50, density: 0.18 }] },
  touge:     { zenith: 0x5a86bb, layers: [{ kind: 'peaks', seed: 21, height: 58, shade: 0.28 }, { kind: 'peaks', seed: 22, height: 34, shade: 0.55 }] },
  derby:     { zenith: 0x7a95b5, layers: [{ kind: 'hills', seed: 31, height: 30, shade: 0.32 }, { kind: 'mesa', seed: 32, height: 18, shade: 0.55 }] },
  megaRamp:  { zenith: 0x6a92c4, layers: [{ kind: 'mesa', seed: 41, height: 44, shade: 0.45, tint: 0x9b6b4a, fogMix: 0.56 }, { kind: 'hills', seed: 42, height: 30, shade: 0.52, tint: 0x7c553b, fogMix: 0.42 }] },
  // open world: alpine ranges to the north/west, clean open ocean horizon to the south/southeast
  cityCross: { zenith: 0x6d8db4, layers: [{ kind: 'peaks', seed: 51, height: 76, shade: 0.24, coastalMask: true }, { kind: 'hills', seed: 52, height: 34, shade: 0.42, coastalMask: true }] },
};

function rand(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Silhouette heights (0..1) around the full circle; periodic so the ring has no seam. */
export function ridgeProfile(layer, samples) {
  const r = rand(layer.seed);
  const out = new Float32Array(samples);
  if (layer.kind === 'skyline') {
    // blocks of random width; heights are steps, so the seam is just another block edge
    let i = 0;
    while (i < samples) {
      const w = Math.max(1, Math.round((4 + Math.floor(r() * 14)) * samples / BASE_W));
      const h = r() < (layer.density || 0.5) ? 0.25 + r() * 0.75 : 0.05 + r() * 0.12;
      for (let k = 0; k < w && i < samples; k++, i++) out[i] = h;
    }
    out[samples - 1] = out[0]; // close the ring on the first block's height
    return out;
  }
  // integer frequencies keep the sum periodic over the circle
  const waves = [];
  for (let k = 0; k < 6; k++) {
    waves.push({ f: (k + 1) * 2 + Math.floor(r() * 3), a: 1 / (k + 1.3), p: r() * Math.PI * 2 });
  }
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < samples; i++) {
    const t = (i / samples) * Math.PI * 2;
    let v = 0;
    for (const w of waves) {
      const s = Math.sin(t * w.f + w.p);
      v += w.a * (layer.kind === 'peaks' ? 1 - Math.abs(s) : s);
    }
    out[i] = v;
    lo = Math.min(lo, v); hi = Math.max(hi, v);
  }
  for (let i = 0; i < samples; i++) {
    let h = (out[i] - lo) / (hi - lo || 1);
    if (layer.kind === 'mesa') h = h * 0.35 + 0.6 * Math.min(1, Math.max(0, (h - 0.5) / 0.1)); // flat tops, steep cliffs
    let v = Math.min(1, Math.max(0, 0.08 + h * 0.92));
    if (layer.coastalMask) {
      // Three.js CylinderGeometry: u = i/samples maps theta = u * 2*PI with x = sin(theta), z = cos(theta).
      // North (-Z) is theta = PI; West (-X) is theta = 1.5*PI; South (+Z ocean) is theta = 0 / 2*PI.
      const theta = (i / samples) * Math.PI * 2;
      const nx = Math.sin(theta), nz = Math.cos(theta);
      // Mountain weight highest in North-Northwest (-Z, -X), tapering smoothly to 0 over South/Southeast ocean (+Z, +X)
      const land = Math.max(0, Math.min(1, (-nz * 0.78 - nx * 0.36 + 0.18) / 0.85));
      const smooth = land * land * (3 - 2 * land);
      v *= smooth;
    }
    out[i] = v;
  }
  return out;
}

function silhouetteTexture(layer) {
  const c = document.createElement('canvas');
  c.width = TEX_W; c.height = TEX_H;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(TEX_W, TEX_H);
  const px = img.data;
  const prof = ridgeProfile(layer, TEX_W);
  const r = rand(layer.seed * 7 + 3);
  const set = (x, y, v, g, b, a = 255) => { const i = (y * TEX_W + x) * 4; px[i] = v; px[i + 1] = g; px[i + 2] = b; px[i + 3] = a; };
  const TOP_FEATHER = 4.0;
  const BOT_FEATHER = 14.0;
  for (let x = 0; x < TEX_W; x++) {
    const topF = TEX_H - prof[x] * TEX_H;
    const topStart = Math.max(0, Math.floor(topF - 1));
    // Smooth coastal alpha fade instead of harsh Bayer cutoff
    const coastAlpha = layer.coastalMask ? Math.max(0, Math.min(1, prof[x] / 0.14)) : 1;
    if (coastAlpha <= 0.004) continue;
    for (let y = topStart; y < TEX_H; y++) {
      // Smooth alpha feathering at the top ridge and bottom base
      const tTop = Math.max(0, Math.min(1, (y - topF + 1.0) / TOP_FEATHER));
      const topAlpha = tTop * tTop * (3 - 2 * tTop);
      const tBot = Math.max(0, Math.min(1, (TEX_H - 1 - y) / BOT_FEATHER));
      const botAlpha = tBot * tBot * (3 - 2 * tBot);
      const alpha = Math.round(topAlpha * botAlpha * coastAlpha * 255);
      if (alpha <= 0) continue;
      // white base (tinted by material color); subtle vertical shading and grain
      const depth = Math.max(0, (y - topF) / TEX_H);
      const v = Math.max(0, Math.min(255, 200 + depth * 55 + (r() - 0.5) * 14)) | 0;
      set(x, y, v, v, v, alpha);
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

/** B29: Separate night-only warm lit-window mask texture for distant skyline rings. */
function skylineWindowMaskTexture(layer) {
  const c = document.createElement('canvas');
  c.width = TEX_W; c.height = TEX_H;
  const ctx = c.getContext('2d');
  const img = ctx.createImageData(TEX_W, TEX_H);
  const px = img.data;
  const prof = ridgeProfile(layer, TEX_W);
  const r = rand(layer.seed * 7 + 3);
  const span = TEX_W / BASE_W;
  const vs = TEX_H / BASE_H;
  for (let u = 1; u < BASE_W; u += 3) {
    const x0 = Math.floor(u * span);
    if (prof[x0] <= 0.2) continue;
    const top = Math.round(TEX_H - prof[x0] * TEX_H);
    for (let v = Math.ceil(top / vs) + 2; v < BASE_H - 2; v += 3) {
      if (r() >= 0.22) continue;
      const k = 0.78 + r() * 0.22;
      const wr = Math.round(255 * k);
      const wg = Math.round(220 * k);
      const wb = Math.round(135 * k);
      for (let y = Math.floor(v * vs); y < Math.floor((v + 1) * vs); y++) {
        for (let x = x0; x < Math.floor((u + 1) * span); x++) {
          const i = (y * TEX_W + x) * 4;
          px[i] = wr; px[i + 1] = wg; px[i + 2] = wb; px[i + 3] = 255;
        }
      }
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.wrapS = THREE.RepeatWrapping;
  return tex;
}

function followCamera(mesh, yOffset) {
  mesh.onBeforeRender = function (renderer, scene, camera) {
    mesh.position.set(camera.position.x, camera.position.y + yOffset, camera.position.z);
    mesh.updateMatrixWorld();
  };
}

const SKIRT_DEPTH = 260; // extends deep below mountain base so no sky gap or floating base appears on climbs

function buildSkirtedRingGeo(radius, height) {
  // 2 height segments -> 3 rings of vertices (top = +height, mountain base = 0, skirt bottom = -SKIRT_DEPTH)
  const radialSegs = 96;
  const geo = new THREE.CylinderGeometry(radius, radius, height, radialSegs, 2, true);
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const ringVerts = radialSegs + 1;
  for (let i = 0; i < ringVerts; i++) {
    // Row 0: top of silhouette
    pos.setY(i, height);
    uv.setY(i, 1.0);
    // Row 1: mountain base
    pos.setY(ringVerts + i, 0.0);
    uv.setY(ringVerts + i, 0.004);
    // Row 2: downward skirt (samples bottom row of silhouetteTexture: opaque under land, transparent over ocean)
    pos.setY(ringVerts * 2 + i, -SKIRT_DEPTH);
    uv.setY(ringVerts * 2 + i, 0.0);
  }
  pos.needsUpdate = true;
  uv.needsUpdate = true;
  return geo;
}

function followHorizonRing(mesh) {
  mesh.onBeforeRender = function (renderer, scene, camera) {
    // A40 / P74: Anchor horizon ring at camera.y - 18 so it never sinks below rooftops/hills
    const baseY = camera.position.y - 18;
    mesh.position.set(camera.position.x, baseY, camera.position.z);
    mesh.updateMatrixWorld();
  };
}

export function createHorizon(scene) {
  const root = new THREE.Group();
  root.name = 'horizon';
  scene.add(root);

  // PROP-102: Sky dome rendered as infinite backdrop via GLSL uniforms (zero per-frame CPU color uploads)
  const domeGeo = new THREE.SphereGeometry(DOME_RADIUS, 24, 12);
  // A37: 3-band atmospheric sky gradient (horizon haze -> mid-sky scattering band -> zenith)
  const domeUniforms = {
    uFogColor: { value: new THREE.Color(0x9fb3c4) },
    uMidSkyColor: { value: new THREE.Color(0x88a8c6) },
    uZenithColor: { value: new THREE.Color(0x5278aa) },
    uDomeRadius: { value: DOME_RADIUS },
  };
  const bayerGlsl = (registry.PSXPipeline && registry.PSXPipeline.BAYER_GLSL)
    ? registry.PSXPipeline.BAYER_GLSL
    : 'float psxBayer4x4(vec2 p){vec2 c=floor(mod(p,4.0));vec2 b0=mod(c,2.0);vec2 b1=floor(c*0.5);return (abs(b0.x-b0.y)*8.0+b0.y*4.0+abs(b1.x-b1.y)*2.0+b1.y)/16.0;}';
  const domeMat = new THREE.ShaderMaterial({
    uniforms: domeUniforms,
    vertexShader: [
      'varying float vLocalY;',
      'void main() {',
      '  vLocalY = position.y;',
      '  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);',
      '}'
    ].join('\n'),
    fragmentShader: [
      'uniform vec3 uFogColor;',
      'uniform vec3 uMidSkyColor;',
      'uniform vec3 uZenithColor;',
      'uniform float uDomeRadius;',
      'varying float vLocalY;',
      bayerGlsl,
      'void main() {',
      '  float h = clamp(vLocalY / max(1.0, uDomeRadius), 0.0, 1.0);',
      '  float bandLo = smoothstep(0.0, 0.28, h);',
      '  float bandHi = smoothstep(0.22, 0.88, pow(h, 0.72));',
      '  vec3 col = mix(uFogColor, uMidSkyColor, bandLo);',
      '  col = mix(col, uZenithColor, bandHi);',
      '  float dither = psxBayer4x4(gl_FragCoord.xy) - 0.5;',
      '  col = clamp(floor(col * 31.0 + dither + 0.5) / 31.0, 0.0, 1.0);',
      '  gl_FragColor = vec4(col, 1.0);',
      '}'
    ].join('\n'),
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
    depthTest: false,
  });
  const dome = new THREE.Mesh(domeGeo, domeMat);
  dome.renderOrder = -60;
  dome.frustumCulled = false;
  followCamera(dome, 0);
  root.add(dome);

  let rings = [];
  let style = HORIZON_STYLES.proving;
  const zenith = new THREE.Color();
  const tmp = new THREE.Color();
  const hsl = { h: 0, s: 0, l: 0 };
  let lastFogHex = -1, lastHazeQ = -1, lastZenith = -1;
  let lastCameraFar = -1;
  let curRingScale = 1;
  const skylineNightUniform = { value: 0.0 };

  function applyRingScale(ring) {
    const baseR = (ring.userData && ring.userData.baseRadius) || RING_RADIUS;
    const maxH = (ring.userData && ring.userData.styleMaxHeight) || 40;
    // A40 / P74: Scale cylinder height proportionally to radius * 0.22 for constant ~12-16 deg angular height
    const worldRadius = baseR * curRingScale;
    const yScale = (worldRadius * 0.22) / Math.max(1, maxH);
    ring.scale.set(curRingScale, yScale, curRingScale);
  }

  function syncCameraFar(camera) {
    if (!camera || !camera.far || camera.far === lastCameraFar) return;
    lastCameraFar = camera.far;
    const domeScale = (camera.far * 0.94) / DOME_RADIUS;
    curRingScale = (camera.far * 0.88) / RING_RADIUS;
    dome.scale.setScalar(domeScale);
    for (let i = 0; i < rings.length; i++) {
      applyRingScale(rings[i]);
    }
  }

  function haze() {
    // 0 on a clear day, towards 1 when weather pulls the fog in to ~60% of its clear distance
    const clear = (typeof scene.userData.baseFogFar === 'number')
      ? scene.userData.baseFogFar
      : (195 * (scene.userData.fogScale || 1));
    const far = scene.fog ? scene.fog.far : clear;
    return Math.min(1, Math.max(0, (clear - far) / (clear * 0.4)));
  }

  function recolor() {
    const fog = scene.fog ? scene.fog.color : tmp.setHex(0x9fb3c4);
    const h = haze();
    const fogHex = fog.getHex();
    const hazeQ = Math.round(h * 100);
    if (fogHex === lastFogHex && hazeQ === lastHazeQ && style.zenith === lastZenith) return;
    lastFogHex = fogHex; lastHazeQ = hazeQ; lastZenith = style.zenith;
    const fogL = fog.getHSL(hsl).l;
    const isNightPreset = scene && scene.userData && scene.userData.weatherPreset === 'night';
    skylineNightUniform.value = isNightPreset ? 1.0 : Math.max(0, Math.min(1, (0.28 - fogL) / 0.16));
    zenith.setHex(style.zenith).lerp(fog, 0.25 + h * 0.75);
    // night and thermal skies stay dark: the zenith never ends up much brighter than the fog
    if (zenith.getHSL(hsl).l > fogL + 0.15) zenith.copy(fog).multiplyScalar(0.8);
    domeUniforms.uFogColor.value.copy(fog);
    domeUniforms.uMidSkyColor.value.copy(fog).lerp(zenith, 0.42);
    domeUniforms.uZenithColor.value.copy(zenith);
    const fogLum = Math.max(0.06, Math.min(1.18, fogL / 0.65));
    for (let idx = 0; idx < rings.length; idx++) {
      const ring = rings[idx];
      // PROP-56: Progressive aerial haze across 2 parallax planes (mix(mountainCol, fogCol, 0.55..0.82))
      const baseFogMix = idx === 0 ? 0.78 : 0.58;
      const layerFogMix = (typeof ring.userData.fogMix === 'number') ? ring.userData.fogMix : baseFogMix;
      const fogMix = Math.min(0.95, layerFogMix + h * 0.16);
      if (typeof ring.userData.tint === 'number') {
        tmp.setHex(ring.userData.tint).multiplyScalar(fogLum);
      } else {
        const darkFactor = 1 - ring.userData.shade;
        tmp.copy(fog).multiplyScalar(darkFactor);
      }
      ring.material.color.copy(tmp).lerp(fog, fogMix);
    }
    // A40 / P74: sharedSkyTop is owned centrally by volumetric_atmosphere.js (no competing onBeforeRender write race)
    if (sharedSkyTop && sharedSkyTop.isColor && scene && scene.userData && scene.userData.weatherPreset) {
      domeUniforms.uZenithColor.value.lerp(sharedSkyTop, 0.35);
    }
  }

  function clearRings() {
    for (const ring of rings) {
      root.remove(ring);
      ring.geometry.dispose();
      ring.material.map.dispose();
      if (ring.userData && ring.userData.winMaskTex) ring.userData.winMaskTex.dispose();
      ring.material.dispose();
    }
    rings = [];
  }

  function setMap(mapId) {
    style = HORIZON_STYLES[mapId] || HORIZON_STYLES.proving;
    clearRings();
    let styleMaxHeight = 1;
    for (let k = 0; k < style.layers.length; k++) {
      if (style.layers[k].height > styleMaxHeight) styleMaxHeight = style.layers[k].height;
    }
    style.layers.forEach((layer, i) => {
      const radius = RING_RADIUS - i * 18; // 2 concentric parallax silhouette planes
      const geo = buildSkirtedRingGeo(radius, layer.height);
      // PROP-102 + A40 / P74: Infinite backdrop with smooth alpha feathering (transparent: true, no harsh alphaTest cutoff)
      const mat = new THREE.MeshBasicMaterial({
        map: silhouetteTexture(layer), side: THREE.BackSide, fog: false,
        transparent: true, depthWrite: false, depthTest: true,
      });
      let winMaskTex = null;
      if (layer.kind === 'skyline') {
        winMaskTex = skylineWindowMaskTexture(layer);
        mat.customProgramCacheKey = function () { return 'horizon_skyline_night'; };
        mat.onBeforeCompile = function (shader) {
          shader.uniforms.uWinMask = { value: winMaskTex };
          shader.uniforms.uNightFactor = skylineNightUniform;
          shader.fragmentShader = 'uniform sampler2D uWinMask;\nuniform float uNightFactor;\n' + shader.fragmentShader;
          shader.fragmentShader = shader.fragmentShader.replace(
            '#include <dithering_fragment>',
            'vec3 skyWin = texture2D(uWinMask, vUv).rgb * uNightFactor;\ngl_FragColor.rgb = min(vec3(1.0), gl_FragColor.rgb + skyWin);\n#include <dithering_fragment>'
          );
        };
      }
      if (registry.PSXPipeline && registry.PSXPipeline.applyPSXDitherToMaterial) {
        registry.PSXPipeline.applyPSXDitherToMaterial(mat, 'horizon_ring');
      }
      const ring = new THREE.Mesh(geo, mat);
      ring.renderOrder = -50 + i;
      ring.frustumCulled = false;
      ring.userData.shade = layer.shade;
      ring.userData.baseRadius = radius;
      ring.userData.styleMaxHeight = styleMaxHeight;
      if (typeof layer.tint === 'number') ring.userData.tint = layer.tint;
      if (typeof layer.fogMix === 'number') ring.userData.fogMix = layer.fogMix;
      if (winMaskTex) ring.userData.winMaskTex = winMaskTex;
      applyRingScale(ring);
      followHorizonRing(ring);
      root.add(ring);
      rings.push(ring);
    });
    lastFogHex = -1; lastHazeQ = -1; lastZenith = -1;
    recolor();
  }

  // recolor once per frame, piggybacking on the dome's render callback
  const follow = dome.onBeforeRender;
  dome.onBeforeRender = function (renderer, s, camera, geometry, material, group) {
    syncCameraFar(camera);
    recolor();
    follow.call(this, renderer, s, camera, geometry, material, group);
  };

  function dispose() {
    clearRings();
    root.remove(dome);
    domeGeo.dispose();
    domeMat.dispose();
    if (scene) scene.remove(root);
  }

  setMap('proving');
  return { setMap, root, dispose };
}
