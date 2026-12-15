import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import '../src/render/skip_hidden_matrices.js';

describe('matrix updates skip hidden subtrees', () => {
  it('leaves a hidden child alone and catches it up the moment it is shown', () => {
    const scene = new THREE.Scene();
    const car = new THREE.Group(); scene.add(car);
    const part = new THREE.Group(); part.position.set(0, 1, 0); car.add(part);
    const bolt = new THREE.Object3D(); bolt.position.set(1, 0, 0); part.add(bolt);
    scene.updateMatrixWorld();
    part.visible = false;
    car.position.set(10, 0, 0);
    scene.updateMatrixWorld();
    // skipped while hidden
    expect(new THREE.Vector3().setFromMatrixPosition(bolt.matrixWorld).x).toBe(1);
    part.visible = true;
    scene.updateMatrixWorld();
    const p = new THREE.Vector3().setFromMatrixPosition(bolt.matrixWorld);
    expect([p.x, p.y, p.z]).toEqual([11, 1, 0]);
  });

  it('still updates a hidden object asked directly, and getWorldPosition stays right', () => {
    const scene = new THREE.Scene();
    const root = new THREE.Group(); root.visible = false; scene.add(root);
    const anchor = new THREE.Object3D(); anchor.position.set(0, 0, -2); root.add(anchor);
    root.position.set(5, 0, 0);
    scene.updateMatrixWorld();
    root.updateMatrixWorld(true);
    expect(root.localToWorld(new THREE.Vector3(0, 0, -2)).x).toBe(5);
    root.position.set(7, 0, 0);
    expect(anchor.getWorldPosition(new THREE.Vector3()).x).toBe(7);
  });
});
