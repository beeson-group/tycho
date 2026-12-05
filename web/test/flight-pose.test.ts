import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { blendPoses, flightPose, posesFly, type FlightPose } from '../src/runtime/renderer';

const pose = (): FlightPose => ({ quaternion: new THREE.Quaternion(), half: 1, nx: 0, ny: 0, fov: 35 });

function perspective(): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(35, 1.5, 0.1, 100);
  camera.position.set(0, 0, 5);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  return camera;
}

describe('the poses of a flight', () => {
  it('fly between two perspective cameras that have the target in front, and every blended pose is finite', () => {
    const a = flightPose(perspective(), new THREE.Vector3(0, 0, 0), 1.5, null, pose());
    const b = flightPose(perspective(), new THREE.Vector3(1, 0, -3), 1.5, null, pose());
    expect(posesFly(a, b)).toBe(true);
    for (const s of [0, 0.25, 0.5, 1]) {
      const p = blendPoses(a, b, s, pose());
      expect([p.half, p.nx, p.ny, p.fov].every(Number.isFinite)).toBe(true);
    }
  });

  it('do not fly when the target is behind a perspective camera, where the blended half width would not be a number', () => {
    const front = flightPose(perspective(), new THREE.Vector3(0, 0, 0), 1.5, null, pose());
    const behind = flightPose(perspective(), new THREE.Vector3(0, 0, 9), 1.5, null, pose());
    expect(behind.half).toBeLessThan(0);
    expect(Number.isNaN(blendPoses(behind, front, 0.5, pose()).half)).toBe(true);
    expect(posesFly(behind, front)).toBe(false);
    expect(posesFly(front, behind)).toBe(false);
  });

  it('do not fly when the target is in the plane of a perspective camera', () => {
    const front = flightPose(perspective(), new THREE.Vector3(0, 0, 0), 1.5, null, pose());
    const beside = flightPose(perspective(), new THREE.Vector3(2, 0, 5), 1.5, null, pose());
    expect(posesFly(beside, front)).toBe(false);
  });
});
