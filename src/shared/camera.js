/**
 * A wall behind the car pulled the chase camera in. If that leaves it closer than `keepOut`
 * metres (horizontally) to the car's pivot, raise it over the roof so it looks down at the car
 * instead of ending up inside the body. Mutates `cam` ({x, y, z}).
 */
export function liftOverCar(px, py, pz, cam, keepOut) {
  const hd = Math.hypot(cam.x - px, cam.z - pz);
  if (hd < keepOut) cam.y = Math.max(cam.y, py + (keepOut - hd) * 0.85 + 0.5);
  return cam;
}
