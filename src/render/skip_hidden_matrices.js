import * as THREE from 'three';

/**
 * Scene-wide matrix updates skip hidden subtrees.
 *
 * three.js walks every object on every render to refresh world matrices, hidden or not. About
 * half of this game's scene graph sits under hidden groups (unused garage parts, cabin
 * interiors, far-LOD details on every car), so that walk cost ~3 ms a frame in a police chase.
 * A hidden child is skipped and flagged, so it recomputes the moment it is shown again; an
 * object asked directly (obj.updateMatrixWorld(), getWorldPosition, localToWorld callers that
 * update first) still updates itself and its subtree, hidden or not.
 */
export function installSkipHiddenMatrices(Object3D = THREE.Object3D) {
  const proto = Object3D.prototype;
  if (/** @type {any} */ (proto.updateMatrixWorld).__skipsHidden) return;
  const fn = function updateMatrixWorld(force) {
    if (this.matrixAutoUpdate) this.updateMatrix();
    if (this.matrixWorldNeedsUpdate || force) {
      if (this.parent === null) this.matrixWorld.copy(this.matrix);
      else this.matrixWorld.multiplyMatrices(this.parent.matrixWorld, this.matrix);
      this.matrixWorldNeedsUpdate = false;
      force = true;
    }
    const children = this.children;
    for (let i = 0, l = children.length; i < l; i++) {
      const c = children[i];
      if (c.visible === false) { c.matrixWorldNeedsUpdate = true; continue; }
      c.updateMatrixWorld(force);
    }
  };
  /** @type {any} */ (fn).__skipsHidden = true;
  proto.updateMatrixWorld = fn;
}

installSkipHiddenMatrices();
