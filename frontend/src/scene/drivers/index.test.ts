/**
 * Unit tests for state-driven visual drivers (window drivers).
 * Tests that hospital_windows and school_windows emissive respond
 * correctly to outage_active and school_curtail_pct.
 */

import { describe, it, expect } from "vitest";
import * as THREE from "three";
import {
  driveHospitalWindows,
  driveSchoolWindows,
  driveTankFill,
} from "@/scene/drivers";

function makeMesh(): THREE.Mesh {
  const mat = new THREE.MeshStandardMaterial({
    emissive: new THREE.Color("#000000"),
    emissiveIntensity: 0,
  });
  return new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
}

describe("driveHospitalWindows — Tier 1, always lit, switches on outage", () => {
  it("shows utility color when not in outage", () => {
    const mesh = makeMesh();
    driveHospitalWindows(mesh, false);
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.emissive.getHex()).toBe(0xfff8e1);
    expect(mat.emissiveIntensity).toBe(1.4);
  });

  it("shows generator bus color during outage", () => {
    const mesh = makeMesh();
    driveHospitalWindows(mesh, true);
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.emissive.getHex()).toBe(0xe0f7fa);
    expect(mat.emissiveIntensity).toBe(1.5);
  });
});

describe("driveSchoolWindows — NOT tier1, dims on curtail/outage", () => {
  it("shows full intensity when not curtailed and not outage", () => {
    const mesh = makeMesh();
    driveSchoolWindows(mesh, 0, false);
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.emissive.getHex()).toBe(0xfff8e1);
    expect(mat.emissiveIntensity).toBe(1.35);
  });

  it("dims proportionally with school_curtail_pct", () => {
    const mesh = makeMesh();
    driveSchoolWindows(mesh, 0.5, false);
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.emissiveIntensity).toBeCloseTo(0.675, 2);
  });

  it("goes to dimmed when fully curtailed", () => {
    const mesh = makeMesh();
    driveSchoolWindows(mesh, 1, false);
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.emissive.getHex()).toBe(0x1e293b);
    expect(mat.emissiveIntensity).toBe(0.1);
  });

  it("turns off during outage regardless of curtail", () => {
    const mesh = makeMesh();
    driveSchoolWindows(mesh, 0, true);
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.emissive.getHex()).toBe(0x1e293b);
    expect(mat.emissiveIntensity).toBe(0.1);
  });

  it("clamps out-of-range curtail values", () => {
    const mesh = makeMesh();
    driveSchoolWindows(mesh, 1.5, false); // > 1, should clamp
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.emissive.getHex()).toBe(0x1e293b);
    expect(mat.emissiveIntensity).toBe(0.1);
  });
});

describe("driveTankFill — proportional water height inside [2.30..6.10] glass tank", () => {
  it("fills 100% of the glass shell when tank_m == tank_max_m (8.0 m)", () => {
    const mesh = makeMesh();
    driveTankFill(mesh, 8.0, 2.4, 8.0);
    expect(mesh.scale.y).toBeCloseTo(1.0, 4);
    expect(mesh.position.y).toBeCloseTo(4.2, 4);
  });

  it("fills exact half height (scale 0.5, center 3.25) when tank_m == 4.0 m", () => {
    const mesh = makeMesh();
    driveTankFill(mesh, 4.0, 2.4, 8.0);
    expect(mesh.scale.y).toBeCloseTo(0.5, 4);
    expect(mesh.position.y).toBeCloseTo(3.25, 4);
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.emissive.getHex()).toBe(0x29b6f6);
  });

  it("turns red and lowers below the 2.4 m datum when tank_m < 2.4 m", () => {
    const mesh = makeMesh();
    driveTankFill(mesh, 1.2, 2.4, 8.0);
    expect(mesh.scale.y).toBeCloseTo(0.15, 4);
    expect(mesh.position.y).toBeCloseTo(2.3 + (0.15 * 3.8) / 2, 4);
    const mat = mesh.material as THREE.MeshStandardMaterial;
    expect(mat.emissive.getHex()).toBe(0xff1744);
  });

  it("stays anchored cleanly on the tank floor when empty (0 m)", () => {
    const mesh = makeMesh();
    driveTankFill(mesh, 0.0, 2.4, 8.0);
    expect(mesh.scale.y).toBeCloseTo(0.015, 4);
    expect(mesh.position.y).toBeCloseTo(2.3 + (0.015 * 3.8) / 2, 4);
  });
});
