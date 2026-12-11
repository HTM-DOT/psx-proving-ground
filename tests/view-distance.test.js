import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import PSXPipeline from '../src/render/psx_pipeline.js';
import PSXSandboxWeather from '../src/world/sandbox_weather.js';

describe('view distance', () => {
  it('moves the far plane and fog and records the fog scale', () => {
    const camera = new THREE.PerspectiveCamera(58, 1, 0.35, 240);
    const scene = new THREE.Scene();
    scene.fog = new THREE.Fog(0xffffff, 48, 195);
    const spy = vi.spyOn(camera, 'updateProjectionMatrix');
    PSXPipeline.applyViewDistance(camera, scene, 900, 120, 820);
    expect(camera.far).toBe(900);
    expect(spy).toHaveBeenCalled();
    expect(scene.fog.near).toBe(120);
    expect(scene.fog.far).toBe(820);
    expect(scene.userData.fogScale).toBeCloseTo(820 / 195, 6);
    PSXPipeline.applyViewDistance(camera, scene, 240, 48, 195);
    expect(scene.userData.fogScale).toBe(1);
  });
  it('scales weather fog to the map view distance', () => {
    const fog = PSXSandboxWeather.WEATHER_PRESETS.fog;
    const big = PSXSandboxWeather.scaledFog(fog, 820 / 195);
    expect(big.far).toBeLessThan(820 * 0.5);
    expect(big.far).toBeGreaterThan(fog.fogFar);
    expect(PSXSandboxWeather.scaledFog(fog, 1)).toEqual({ near: fog.fogNear, far: fog.fogFar });
  });
});
