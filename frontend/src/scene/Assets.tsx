/**
 * ParallelTown — 14 reference-matched architectural & industrial asset models.
 *
 * Sub-mesh names match `contract/api_contract.json` → `asset_registry[].sub_mesh`
 * exactly (`residential_houses_instanced` [0..5], `ev_bays_instanced` [0..5],
 * `bess_containers_0`…`bess_containers_2`, etc.).
 *
 * Shared geometries and procedural PBR CanvasTextures are cached at module
 * scope so all 8 viewports render at 60 FPS with minimal draw/memory overhead.
 */

import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import type { MicrogridState } from "@/models/contract";
import {
  MeshRefs,
  UvOffsets,
  applyStateToMeshRefs,
  createPowerTubesMaterial,
  nightFactor,
} from "@/scene/drivers";
import { guardrailAssetStatusesFromState } from "@/state/guardrails";
import { useAppStore } from "@/state/store";
import {
  ASSET_POS,
  BRIDGE_CENTER_X,
  BRIDGE_SPAN_X,
  BRIDGE_Z,
  EXPANSION_PLOTS,
  RIVER_BANK_OFFSET,
  RIVER_HALF_W,
  ROADS,
  TERRAIN_DEPTH,
  TERRAIN_HALF_D,
  TERRAIN_HALF_W,
  TERRAIN_WIDTH,
  TRAFFIC_LOOP,
  riverCenterX,
} from "./townLayout";
import { RiverWater } from "./RiverWater";
import { WaterConduits } from "./WaterConduits";
import { AgentNodes } from "./AgentNodes";

// ----------------------------------------------------------------------
// Procedural High-Poly Geometry Helpers
// ----------------------------------------------------------------------

function mergeGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];
  let totalVerts = 0;

  for (const g of geos) {
    const nonIdx = g.index ? g.toNonIndexed() : g.clone();
    if (!nonIdx.attributes.normal) {
      nonIdx.computeVertexNormals();
    }
    const count = nonIdx.attributes.position.count;
    if (!nonIdx.attributes.uv) {
      nonIdx.setAttribute(
        "uv",
        new THREE.BufferAttribute(new Float32Array(count * 2), 2),
      );
    }
    totalVerts += count;
    prepared.push(nonIdx);
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);

  let offset = 0;
  for (const g of prepared) {
    const pos = g.attributes.position as THREE.BufferAttribute;
    const norm = g.attributes.normal as THREE.BufferAttribute;
    const uv = g.attributes.uv as THREE.BufferAttribute;
    const count = pos.count;

    positions.set(pos.array as Float32Array, offset * 3);
    normals.set(norm.array as Float32Array, offset * 3);
    uvs.set(uv.array as Float32Array, offset * 2);

    offset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  merged.computeBoundingSphere();
  return merged;
}

function transformed(
  geo: THREE.BufferGeometry,
  pos?: [number, number, number],
  rot?: [number, number, number],
  scale?: [number, number, number],
): THREE.BufferGeometry {
  const g = geo.clone();
  if (scale) g.scale(scale[0], scale[1], scale[2]);
  if (rot) {
    const m = new THREE.Matrix4().makeRotationFromEuler(
      new THREE.Euler(rot[0], rot[1], rot[2]),
    );
    g.applyMatrix4(m);
  }
  if (pos) g.translate(pos[0], pos[1], pos[2]);
  return g;
}

function createChamferedBox(
  w: number,
  h: number,
  d: number,
  bevel = 0.045,
  bevelSegments = 2,
): THREE.BufferGeometry {
  const b = Math.min(bevel, w * 0.22, h * 0.22, d * 0.22);
  const iw = Math.max(0.01, w - 2 * b);
  const id = Math.max(0.01, d - 2 * b);
  const ih = Math.max(0.01, h - 2 * b);

  const shape = new THREE.Shape();
  const hw = iw / 2;
  const hd = id / 2;
  shape.moveTo(-hw, -hd);
  shape.lineTo(hw, -hd);
  shape.lineTo(hw, hd);
  shape.lineTo(-hw, hd);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: ih,
    bevelEnabled: true,
    bevelThickness: b,
    bevelSize: b,
    bevelOffset: 0,
    bevelSegments,
    curveSegments: 4,
  });

  geo.rotateX(-Math.PI / 2);
  geo.center();
  geo.computeVertexNormals();
  return geo;
}

/**
 * Glowing cyan inset LED border strip seen around every reference tile plinth.
 */
function createCyanPadBorder(
  w: number,
  d: number,
  y: number,
  inset = 0.24,
  thickness = 0.065,
): THREE.BufferGeometry {
  const iw = Math.max(0.4, w - inset * 2);
  const id = Math.max(0.4, d - inset * 2);
  const parts = [
    transformed(new THREE.BoxGeometry(iw, 0.03, thickness), [0, y, -id / 2]),
    transformed(new THREE.BoxGeometry(iw, 0.03, thickness), [0, y, id / 2]),
    transformed(new THREE.BoxGeometry(thickness, 0.03, id), [-iw / 2, y, 0]),
    transformed(new THREE.BoxGeometry(thickness, 0.03, id), [iw / 2, y, 0]),
  ];
  const merged = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return merged;
}

function createGabledRoof(
  w: number,
  h: number,
  d: number,
  overhang = 0.14,
): THREE.BufferGeometry {
  const rw = w + overhang * 2;
  const rd = d + overhang * 2;
  const bevel = 0.025;

  const shape = new THREE.Shape();
  shape.moveTo(-rw / 2, 0);
  shape.lineTo(rw / 2, 0);
  shape.lineTo(0, h);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.05, rd - bevel * 2),
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 2,
  });

  geo.center();
  geo.computeVertexNormals();
  return geo;
}

function createHippedRoof(
  w: number,
  h: number,
  d: number,
  overhang = 0.18,
): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(0.14, 1, h, 4, 2);
  geo.rotateY(Math.PI / 4);
  const sx = (w + overhang * 2) / Math.SQRT2;
  const sz = (d + overhang * 2) / Math.SQRT2;
  geo.scale(sx, 1, sz);
  geo.computeVertexNormals();
  return geo;
}

function createPorcelainBushing(
  height = 0.56,
  baseRadius = 0.072,
  sheds = 5,
): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [
    new THREE.Vector2(0.001, 0),
    new THREE.Vector2(baseRadius * 1.15, 0),
    new THREE.Vector2(baseRadius * 1.15, height * 0.1),
  ];

  const bodyStart = height * 0.12;
  const bodyEnd = height * 0.88;
  const step = (bodyEnd - bodyStart) / sheds;

  for (let i = 0; i < sheds; i++) {
    const y0 = bodyStart + i * step;
    pts.push(new THREE.Vector2(baseRadius * 0.6, y0 + step * 0.15));
    pts.push(new THREE.Vector2(baseRadius * 1.26, y0 + step * 0.5));
    pts.push(new THREE.Vector2(baseRadius * 0.6, y0 + step * 0.85));
  }

  pts.push(new THREE.Vector2(baseRadius * 0.5, height * 0.92));
  pts.push(new THREE.Vector2(baseRadius * 0.8, height));
  pts.push(new THREE.Vector2(0.001, height));

  const geo = new THREE.LatheGeometry(pts, 18);
  geo.computeVertexNormals();
  return geo;
}

function createStrut(
  a: THREE.Vector3,
  b: THREE.Vector3,
  radius: number,
  radialSegments = 8,
): THREE.BufferGeometry {
  const dir = new THREE.Vector3().subVectors(b, a);
  const len = dir.length();
  const mid = new THREE.Vector3().addVectors(a, b).multiplyScalar(0.5);
  const geo = new THREE.CylinderGeometry(radius, radius, len, radialSegments, 1);
  const quat = new THREE.Quaternion().setFromUnitVectors(
    new THREE.Vector3(0, 1, 0),
    dir.normalize(),
  );
  geo.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(quat));
  geo.translate(mid.x, mid.y, mid.z);
  return geo;
}

function createLatticeTower(
  baseW: number,
  topW: number,
  height: number,
  tiers: number,
  legRadius = 0.05,
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const braceR = legRadius * 0.55;

  const cornersAt = (yFrac: number): THREE.Vector3[] => {
    const y = yFrac * height;
    const hw = THREE.MathUtils.lerp(baseW, topW, yFrac) * 0.5;
    return [
      new THREE.Vector3(-hw, y, -hw),
      new THREE.Vector3(hw, y, -hw),
      new THREE.Vector3(hw, y, hw),
      new THREE.Vector3(-hw, y, hw),
    ];
  };

  const bot = cornersAt(0);
  const top = cornersAt(1);
  for (let c = 0; c < 4; c++) {
    parts.push(createStrut(bot[c], top[c], legRadius, 10));
  }

  for (let t = 0; t < tiers; t++) {
    const f0 = t / tiers;
    const f1 = (t + 1) / tiers;
    const c0 = cornersAt(f0);
    const c1 = cornersAt(f1);

    for (let side = 0; side < 4; side++) {
      const next = (side + 1) % 4;
      parts.push(createStrut(c1[side], c1[next], braceR, 6));
      parts.push(createStrut(c0[side], c1[next], braceR * 0.85, 6));
      parts.push(createStrut(c0[next], c1[side], braceR * 0.85, 6));
    }
  }

  const merged = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return merged;
}

function createRoundedConduitPath(
  points: [number, number, number][],
  cornerRadius = 0.65,
): THREE.CurvePath<THREE.Vector3> {
  const path = new THREE.CurvePath<THREE.Vector3>();
  const vecs = points.map((p) => new THREE.Vector3(p[0], p[1], p[2]));

  let cursor = vecs[0].clone();
  for (let i = 1; i < vecs.length - 1; i++) {
    const prev = vecs[i - 1];
    const curr = vecs[i];
    const next = vecs[i + 1];

    const vIn = new THREE.Vector3().subVectors(curr, prev);
    const vOut = new THREE.Vector3().subVectors(next, curr);
    const lenIn = vIn.length();
    const lenOut = vOut.length();
    const r = Math.min(cornerRadius, lenIn * 0.35, lenOut * 0.35);

    const pStart = curr.clone().addScaledVector(vIn.normalize(), -r);
    const pEnd = curr.clone().addScaledVector(vOut.normalize(), r);

    if (cursor.distanceTo(pStart) > 0.001) {
      path.add(new THREE.LineCurve3(cursor, pStart));
    }
    path.add(new THREE.QuadraticBezierCurve3(pStart, curr.clone(), pEnd));
    cursor = pEnd;
  }

  const last = vecs[vecs.length - 1];
  if (cursor.distanceTo(last) > 0.001) {
    path.add(new THREE.LineCurve3(cursor, last));
  }
  return path;
}

/**
 * Deterministic PRNG for repeatable low-poly faceting & vertex color variation.
 */
function seededHash(x: number, y: number, z: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
  return n - Math.floor(n);
}

/**
 * Converts geometry to non-indexed, optionally jitters vertices deterministically,
 * recomputes flat face normals, and writes per-vertex color with height-based AO.
 */
function facetAndColor(
  geo: THREE.BufferGeometry,
  baseHex: string,
  options: {
    jitter?: [number, number, number];
    colorVariance?: number;
    aoMinY?: number;
    aoMaxY?: number;
    aoStrength?: number;
  } = {},
): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  const pos = g.attributes.position as THREE.BufferAttribute;
  const count = pos.count;

  const [jx, jy, jz] = options.jitter ?? [0, 0, 0];
  if (jx > 0 || jy > 0 || jz > 0) {
    for (let i = 0; i < count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const h1 = seededHash(Math.round(x * 20), Math.round(y * 20), Math.round(z * 20)) - 0.5;
      const h2 = seededHash(Math.round(z * 20), Math.round(x * 20), Math.round(y * 20)) - 0.5;
      const h3 = seededHash(Math.round(y * 20), Math.round(z * 20), Math.round(x * 20)) - 0.5;
      pos.setXYZ(i, x + h1 * jx, y + h2 * jy, z + h3 * jz);
    }
    pos.needsUpdate = true;
  }

  g.computeVertexNormals();

  const base = new THREE.Color(baseHex);
  const colors = new Float32Array(count * 3);
  const variance = options.colorVariance ?? 0.08;
  const aoMinY = options.aoMinY ?? -2.4;
  const aoMaxY = options.aoMaxY ?? 0.0;
  const aoStrength = options.aoStrength ?? 0.25;

  for (let i = 0; i < count; i += 3) {
    const cx = (pos.getX(i) + pos.getX(i + 1) + pos.getX(i + 2)) / 3;
    const cy = (pos.getY(i) + pos.getY(i + 1) + pos.getY(i + 2)) / 3;
    const cz = (pos.getZ(i) + pos.getZ(i + 1) + pos.getZ(i + 2)) / 3;
    const fVar = (seededHash(cx * 3.1, cy * 5.7, cz * 2.9) - 0.5) * variance;

    for (let k = 0; k < 3; k++) {
      const vy = pos.getY(i + k);
      const aoT = THREE.MathUtils.clamp((vy - aoMinY) / Math.max(0.001, aoMaxY - aoMinY), 0, 1);
      const ao = 1 - aoStrength * (1 - aoT);
      const c = base.clone().offsetHSL(0, 0, fVar).multiplyScalar(ao);
      colors[(i + k) * 3] = c.r;
      colors[(i + k) * 3 + 1] = c.g;
      colors[(i + k) * 3 + 2] = c.b;
    }
  }
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return g;
}

/**
 * Merges geometries that may have vertex `color` attributes (fills white if missing).
 */
function mergeColoredGeometries(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const prepared: THREE.BufferGeometry[] = [];
  let totalVerts = 0;

  for (const g of geos) {
    const nonIdx = g.index ? g.toNonIndexed() : g.clone();
    if (!nonIdx.attributes.normal) nonIdx.computeVertexNormals();
    const count = nonIdx.attributes.position.count;
    if (!nonIdx.attributes.uv) {
      nonIdx.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    if (!nonIdx.attributes.color) {
      const col = new Float32Array(count * 3).fill(1);
      nonIdx.setAttribute("color", new THREE.BufferAttribute(col, 3));
    }
    totalVerts += count;
    prepared.push(nonIdx);
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const colors = new Float32Array(totalVerts * 3);

  let offset = 0;
  for (const g of prepared) {
    const pos = g.attributes.position as THREE.BufferAttribute;
    const norm = g.attributes.normal as THREE.BufferAttribute;
    const uv = g.attributes.uv as THREE.BufferAttribute;
    const col = g.attributes.color as THREE.BufferAttribute;
    const count = pos.count;

    positions.set(pos.array as Float32Array, offset * 3);
    normals.set(norm.array as Float32Array, offset * 3);
    uvs.set(uv.array as Float32Array, offset * 2);
    colors.set(col.array as Float32Array, offset * 3);

    offset += count;
    g.dispose();
  }

  const merged = new THREE.BufferGeometry();
  merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  merged.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  merged.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  merged.computeBoundingSphere();
  return merged;
}

/**
 * Crisp faceted low-poly tree + optional ground bush matching 01_terrain_slab.png.
 */
function createStylizedTree(scale = 1, includeBush = true): {
  trunks: THREE.BufferGeometry;
  foliage: THREE.BufferGeometry;
} {
  const trunkGeo = facetAndColor(
    transformed(
      new THREE.CylinderGeometry(0.07 * scale, 0.13 * scale, 0.85 * scale, 6),
      [0, 0.425 * scale, 0],
    ),
    "#5B4434",
    { colorVariance: 0.06, aoMinY: 0, aoMaxY: 0.85 * scale, aoStrength: 0.32 },
  );

  const crownMain = facetAndColor(
    transformed(
      new THREE.IcosahedronGeometry(0.56 * scale, 0),
      [0, 1.15 * scale, 0],
    ),
    "#7EA24E",
    {
      jitter: [0.08 * scale, 0.08 * scale, 0.08 * scale],
      colorVariance: 0.14,
      aoMinY: 0.6 * scale,
      aoMaxY: 1.7 * scale,
      aoStrength: 0.28,
    },
  );
  const crownSide = facetAndColor(
    transformed(
      new THREE.IcosahedronGeometry(0.36 * scale, 0),
      [0.28 * scale, 0.95 * scale, 0.18 * scale],
    ),
    "#6E9141",
    {
      jitter: [0.05 * scale, 0.05 * scale, 0.05 * scale],
      colorVariance: 0.12,
      aoMinY: 0.6 * scale,
      aoMaxY: 1.4 * scale,
      aoStrength: 0.25,
    },
  );

  const foliageParts = [crownMain, crownSide];
  if (includeBush) {
    foliageParts.push(
      facetAndColor(
        transformed(
          new THREE.DodecahedronGeometry(0.24 * scale, 0),
          [-0.36 * scale, 0.16 * scale, 0.22 * scale],
        ),
        "#688A3D",
        {
          jitter: [0.04 * scale, 0.03 * scale, 0.04 * scale],
          colorVariance: 0.1,
          aoMinY: 0,
          aoMaxY: 0.4 * scale,
          aoStrength: 0.3,
        },
      ),
    );
  }

  const foliage = mergeColoredGeometries(foliageParts);
  foliageParts.forEach((p) => p.dispose());
  return { trunks: trunkGeo, foliage };
}

// ----------------------------------------------------------------------
// Module-level Procedural PBR Textures (shared across all 8 viewports)
// ----------------------------------------------------------------------
const TEX = (() => {
  const makeCanvas = (w: number, h: number) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  };

  // 1. Concrete slab texture with warm architectural tone, fine aggregate & hairline cracks
  const concCanvas = makeCanvas(256, 256);
  const cCtx = concCanvas.getContext("2d")!;
  cCtx.fillStyle = "#C9C6BE";
  cCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2400; i++) {
    const v = 178 + ((i * 37) % 32);
    cCtx.fillStyle = `rgba(${v},${v - 2},${v - 5},0.24)`;
    cCtx.fillRect((i * 73) % 256, (i * 139) % 256, 2, 2);
  }
  // Subtle expansion joints
  cCtx.strokeStyle = "rgba(82, 88, 94, 0.25)";
  cCtx.lineWidth = 1.5;
  cCtx.strokeRect(1, 1, 254, 254);
  cCtx.beginPath();
  cCtx.moveTo(128, 0);
  cCtx.lineTo(128, 256);
  cCtx.moveTo(0, 128);
  cCtx.lineTo(256, 128);
  cCtx.stroke();
  // Hairline architectural concrete cracks
  cCtx.strokeStyle = "rgba(74, 78, 82, 0.28)";
  cCtx.lineWidth = 1;
  cCtx.beginPath();
  cCtx.moveTo(28, 42);
  cCtx.lineTo(54, 68);
  cCtx.lineTo(48, 92);
  cCtx.lineTo(74, 114);
  cCtx.moveTo(164, 148);
  cCtx.lineTo(192, 174);
  cCtx.lineTo(212, 168);
  cCtx.lineTo(234, 198);
  cCtx.stroke();
  const concrete = new THREE.CanvasTexture(concCanvas);
  concrete.wrapS = concrete.wrapT = THREE.RepeatWrapping;
  concrete.repeat.set(2, 2);

  // 1b. Weathered asphalt aggregate texture
  const aspCanvas = makeCanvas(256, 256);
  const aCtx = aspCanvas.getContext("2d")!;
  aCtx.fillStyle = "#3B4248";
  aCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 3200; i++) {
    const v = 46 + ((i * 29) % 30);
    aCtx.fillStyle = `rgba(${v},${v + 4},${v + 7},0.35)`;
    aCtx.fillRect((i * 83) % 256, (i * 151) % 256, 2, 2);
  }
  const asphalt = new THREE.CanvasTexture(aspCanvas);
  asphalt.wrapS = asphalt.wrapT = THREE.RepeatWrapping;
  asphalt.repeat.set(6, 6);

  // 2. Solar PV cell grid texture (05_solar_array)
  const pvCanvas = makeCanvas(256, 256);
  const pCtx = pvCanvas.getContext("2d")!;
  pCtx.fillStyle = "#163B6B";
  pCtx.fillRect(0, 0, 256, 256);
  // Individual silicon cells
  pCtx.fillStyle = "#0F294A";
  const cols = 6;
  const rows = 10;
  const cw = 256 / cols;
  const ch = 256 / rows;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      pCtx.fillRect(c * cw + 2, r * ch + 2, cw - 4, ch - 4);
      // Fine silver busbar
      pCtx.fillStyle = "rgba(186, 214, 247, 0.35)";
      pCtx.fillRect(c * cw + cw * 0.33, r * ch + 2, 1, ch - 4);
      pCtx.fillRect(c * cw + cw * 0.66, r * ch + 2, 1, ch - 4);
      pCtx.fillStyle = "#0F294A";
    }
  }
  pCtx.strokeStyle = "#CBD5E1";
  pCtx.lineWidth = 6;
  pCtx.strokeRect(3, 3, 250, 250);
  const solarPanel = new THREE.CanvasTexture(pvCanvas);

  // 3. Hospital architectural ribbon-window facade (07_hospital_tier1)
  const hospCanvas = makeCanvas(256, 256);
  const hCtx = hospCanvas.getContext("2d")!;
  hCtx.fillStyle = "#F4F6F8";
  hCtx.fillRect(0, 0, 256, 256);
  for (const y of [36, 112, 188]) {
    // Floor slab band
    hCtx.fillStyle = "#DCE3EA";
    hCtx.fillRect(0, y - 12, 256, 8);
    // Dark recessed ribbon window band
    hCtx.fillStyle = "#2C3E50";
    hCtx.fillRect(14, y, 228, 34);
    // Mullions & subtle sky reflection
    hCtx.fillStyle = "#4A647D";
    for (let x = 20; x < 236; x += 28) {
      hCtx.fillRect(x, y + 3, 22, 28);
    }
  }
  const hospitalFacade = new THREE.CanvasTexture(hospCanvas);
  hospitalFacade.wrapS = hospitalFacade.wrapT = THREE.RepeatWrapping;

  // 4. Rooftop Helipad 'H' texture (07_hospital_tier1)
  const heliCanvas = makeCanvas(256, 256);
  const helCtx = heliCanvas.getContext("2d")!;
  helCtx.fillStyle = "#8C9AA6";
  helCtx.fillRect(0, 0, 256, 256);
  helCtx.strokeStyle = "#F8FAFC";
  helCtx.lineWidth = 14;
  helCtx.beginPath();
  helCtx.arc(128, 128, 96, 0, Math.PI * 2);
  helCtx.stroke();
  helCtx.fillStyle = "#F8FAFC";
  helCtx.fillRect(88, 76, 20, 104);
  helCtx.fillRect(148, 76, 20, 104);
  helCtx.fillRect(88, 118, 80, 20);
  const helipad = new THREE.CanvasTexture(heliCanvas);

  // 5. Suburban house facade + warm emissive windows (09_homes_block)
  const houseCanvas = makeCanvas(256, 256);
  const hmCtx = houseCanvas.getContext("2d")!;
  hmCtx.fillStyle = "#FFFFFF";
  hmCtx.fillRect(0, 0, 256, 256);
  // Horizontal siding lines
  hmCtx.fillStyle = "rgba(0,0,0,0.06)";
  for (let y = 0; y < 256; y += 12) {
    hmCtx.fillRect(0, y, 256, 2);
  }
  // Upper & lower windows with dark frames and warm lit panes
  const winCoords = [
    [42, 44, 44, 48],
    [170, 44, 44, 48],
    [42, 148, 44, 52],
    [170, 148, 44, 52],
  ];
  for (const [wx, wy, ww, wh] of winCoords) {
    hmCtx.fillStyle = "#263238";
    hmCtx.fillRect(wx - 4, wy - 4, ww + 8, wh + 8);
    hmCtx.fillStyle = "#FFE082";
    hmCtx.fillRect(wx, wy, ww, wh);
    hmCtx.fillStyle = "#37474F";
    hmCtx.fillRect(wx + ww / 2 - 2, wy, 4, wh);
    hmCtx.fillRect(wx, wy + wh / 2 - 2, ww, 4);
  }
  // Front door
  hmCtx.fillStyle = "#3E2723";
  hmCtx.fillRect(108, 152, 40, 96);
  const houseFacade = new THREE.CanvasTexture(houseCanvas);

  const houseEmissiveCanvas = makeCanvas(256, 256);
  const heCtx = houseEmissiveCanvas.getContext("2d")!;
  heCtx.fillStyle = "#000000";
  heCtx.fillRect(0, 0, 256, 256);
  for (const [wx, wy, ww, wh] of winCoords) {
    heCtx.fillStyle = "#FFD54F";
    heCtx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
  }
  const houseEmissive = new THREE.CanvasTexture(houseEmissiveCanvas);

  // 6. Brick school facade with stone trim & multi-pane windows (10_school_block)
  const schoolCanvas = makeCanvas(256, 256);
  const sCtx = schoolCanvas.getContext("2d")!;
  sCtx.fillStyle = "#D88A5E";
  sCtx.fillRect(0, 0, 256, 256);
  // Subtle brick courses
  sCtx.fillStyle = "rgba(120, 53, 25, 0.16)";
  for (let y = 0; y < 256; y += 10) {
    sCtx.fillRect(0, y, 256, 2);
  }
  // Cream stone horizontal belt courses
  sCtx.fillStyle = "#EFE5D8";
  sCtx.fillRect(0, 0, 256, 16);
  sCtx.fillRect(0, 122, 256, 12);
  sCtx.fillRect(0, 240, 256, 16);
  // Classroom windows
  for (const wy of [32, 152]) {
    for (const wx of [24, 86, 148, 204]) {
      sCtx.fillStyle = "#EFE5D8";
      sCtx.fillRect(wx - 4, wy - 4, 36, 72);
      sCtx.fillStyle = "#334155";
      sCtx.fillRect(wx, wy, 28, 64);
      sCtx.fillStyle = "#64748B";
      sCtx.fillRect(wx + 2, wy + 2, 11, 28);
      sCtx.fillRect(wx + 15, wy + 2, 11, 28);
      sCtx.fillRect(wx + 2, wy + 34, 11, 28);
      sCtx.fillRect(wx + 15, wy + 34, 11, 28);
    }
  }
  const schoolFacade = new THREE.CanvasTexture(schoolCanvas);
  schoolFacade.wrapS = schoolFacade.wrapT = THREE.RepeatWrapping;

  // 7. Circular school clock face (10_school_block)
  const clockCanvas = makeCanvas(128, 128);
  const clCtx = clockCanvas.getContext("2d")!;
  clCtx.fillStyle = "#F8FAFC";
  clCtx.beginPath();
  clCtx.arc(64, 64, 60, 0, Math.PI * 2);
  clCtx.fill();
  clCtx.strokeStyle = "#334155";
  clCtx.lineWidth = 6;
  clCtx.stroke();
  clCtx.lineWidth = 4;
  clCtx.beginPath();
  clCtx.moveTo(64, 64);
  clCtx.lineTo(64, 26);
  clCtx.moveTo(64, 64);
  clCtx.lineTo(94, 64);
  clCtx.stroke();
  const clockFace = new THREE.CanvasTexture(clockCanvas);

  // 1c. Chain-link diamond wire mesh texture (02_substation_yard)
  const chainCanvas = makeCanvas(128, 128);
  const chCtx = chainCanvas.getContext("2d")!;
  chCtx.clearRect(0, 0, 128, 128);
  chCtx.strokeStyle = "rgba(180, 194, 206, 0.92)";
  chCtx.lineWidth = 3;
  for (let i = -128; i < 256; i += 16) {
    chCtx.beginPath();
    chCtx.moveTo(i, 0);
    chCtx.lineTo(i + 128, 128);
    chCtx.moveTo(i + 128, 0);
    chCtx.lineTo(i, 128);
    chCtx.stroke();
  }
  const chainLink = new THREE.CanvasTexture(chainCanvas);
  chainLink.wrapS = chainLink.wrapT = THREE.RepeatWrapping;
  chainLink.repeat.set(8, 2);

  // 8. Soft warm radial streetlight ground pool texture
  const poolCanvas = makeCanvas(128, 128);
  const lpCtx = poolCanvas.getContext("2d")!;
  if (typeof lpCtx.createRadialGradient === "function") {
    const grad = lpCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0.0, "rgba(255, 246, 204, 0.95)");
    grad.addColorStop(0.35, "rgba(255, 224, 130, 0.55)");
    grad.addColorStop(0.75, "rgba(255, 213, 79, 0.16)");
    grad.addColorStop(1.0, "rgba(255, 213, 79, 0.0)");
    lpCtx.fillStyle = grad;
  } else {
    lpCtx.fillStyle = "rgba(255, 232, 160, 0.35)";
  }
  lpCtx.fillRect(0, 0, 128, 128);
  const lightPool = new THREE.CanvasTexture(poolCanvas);

  return {
    concrete,
    asphalt,
    chainLink,
    lightPool,
    solarPanel,
    hospitalFacade,
    helipad,
    houseFacade,
    houseEmissive,
    schoolFacade,
    clockFace,
  };
})();

// ----------------------------------------------------------------------
// Module-level Cached High-Poly Geometries (shared across 8 viewports)
// ----------------------------------------------------------------------
const GEO = (() => {
  // 01 Terrain Slab — broad 68 x 54 x 2.2 diorama + wide river channel + road bridge + full town road loop
  const zSegs = 64;
  const riverHalfW = RIVER_HALF_W;
  const bankTopOffset = RIVER_BANK_OFFSET;

  // West grassy park plateau (from x = -34 to river west rim)
  const westShape = new THREE.Shape();
  westShape.moveTo(-TERRAIN_HALF_W, -TERRAIN_HALF_D);
  for (let i = 0; i <= zSegs; i++) {
    const z = -TERRAIN_HALF_D + (TERRAIN_DEPTH * i) / zSegs;
    westShape.lineTo(riverCenterX(z) - riverHalfW - bankTopOffset, z);
  }
  westShape.lineTo(-TERRAIN_HALF_W, TERRAIN_HALF_D);
  westShape.closePath();
  const westGeoRaw = new THREE.ExtrudeGeometry(westShape, {
    depth: 0.55,
    bevelEnabled: false,
    curveSegments: 1,
  });
  westGeoRaw.rotateX(Math.PI / 2);
  const westFaceted = facetAndColor(westGeoRaw, "#7E9E55", {
    jitter: [0.07, 0.045, 0.07],
    colorVariance: 0.09,
    aoMinY: -0.55,
    aoMaxY: 0,
    aoStrength: 0.22,
  });
  westGeoRaw.dispose();

  // East build plateau (from river east rim to x = +34)
  const eastShape = new THREE.Shape();
  eastShape.moveTo(TERRAIN_HALF_W, -TERRAIN_HALF_D);
  eastShape.lineTo(TERRAIN_HALF_W, TERRAIN_HALF_D);
  for (let i = zSegs; i >= 0; i--) {
    const z = -TERRAIN_HALF_D + (TERRAIN_DEPTH * i) / zSegs;
    eastShape.lineTo(riverCenterX(z) + riverHalfW + bankTopOffset, z);
  }
  eastShape.closePath();
  const eastGeoRaw = new THREE.ExtrudeGeometry(eastShape, {
    depth: 0.55,
    bevelEnabled: false,
    curveSegments: 1,
  });
  eastGeoRaw.rotateX(Math.PI / 2);
  const eastFaceted = facetAndColor(eastGeoRaw, "#87A65E", {
    jitter: [0.0, 0.0, 0.0],
    colorVariance: 0.05,
    aoMinY: -0.55,
    aoMaxY: 0,
    aoStrength: 0.18,
  });
  eastGeoRaw.dispose();

  const terrainTop = mergeColoredGeometries([westFaceted, eastFaceted]);
  westFaceted.dispose();
  eastFaceted.dispose();

  // Stratified cutaway earth layers (68 x 54, total height ~2.2)
  const topsoilRaw = new THREE.BoxGeometry(TERRAIN_WIDTH, 0.82, TERRAIN_DEPTH, 18, 2, 16);
  topsoilRaw.translate(0, -0.96, 0);
  const terrainTopsoil = facetAndColor(topsoilRaw, "#745B47", {
    jitter: [0.18, 0.09, 0.18],
    colorVariance: 0.11,
    aoMinY: -1.37,
    aoMaxY: -0.55,
    aoStrength: 0.3,
  });
  topsoilRaw.dispose();

  const bedrockRaw = new THREE.BoxGeometry(TERRAIN_WIDTH - 0.3, 0.88, TERRAIN_DEPTH - 0.3, 16, 2, 14);
  bedrockRaw.translate(0, -1.81, 0);
  const terrainBedrock = facetAndColor(bedrockRaw, "#44505B", {
    jitter: [0.22, 0.1, 0.22],
    colorVariance: 0.12,
    aoMinY: -2.25,
    aoMaxY: -1.37,
    aoStrength: 0.34,
  });
  bedrockRaw.dispose();

  // Meandering river channel banks & bed across z in [-27, +27]
  const buildRibbon = (
    xLeftFn: (z: number) => number,
    yLeft: number,
    xRightFn: (z: number) => number,
    yRight: number,
  ): THREE.BufferGeometry => {
    const verts: number[] = [];
    const uvsArr: number[] = [];
    for (let i = 0; i < zSegs; i++) {
      const z0 = -TERRAIN_HALF_D + (TERRAIN_DEPTH * i) / zSegs;
      const z1 = -TERRAIN_HALF_D + (TERRAIN_DEPTH * (i + 1)) / zSegs;
      const xl0 = xLeftFn(z0), xr0 = xRightFn(z0);
      const xl1 = xLeftFn(z1), xr1 = xRightFn(z1);
      verts.push(
        xl0, yLeft, z0, xl1, yLeft, z1, xr1, yRight, z1,
        xl0, yLeft, z0, xr1, yRight, z1, xr0, yRight, z0,
      );
      uvsArr.push(
        0, i / zSegs, 0, (i + 1) / zSegs, 1, (i + 1) / zSegs,
        0, i / zSegs, 1, (i + 1) / zSegs, 1, i / zSegs,
      );
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    g.setAttribute("uv", new THREE.Float32BufferAttribute(uvsArr, 2));
    g.computeVertexNormals();
    return g;
  };

  const bankWestRaw = buildRibbon(
    (z) => riverCenterX(z) - riverHalfW - bankTopOffset,
    0.01,
    (z) => riverCenterX(z) - riverHalfW + 0.36,
    -0.72,
  );
  const bankEastRaw = buildRibbon(
    (z) => riverCenterX(z) + riverHalfW - 0.36,
    -0.72,
    (z) => riverCenterX(z) + riverHalfW + bankTopOffset,
    0.01,
  );
  const bankW = facetAndColor(bankWestRaw, "#C1AA90", {
    jitter: [0.06, 0.04, 0.04],
    colorVariance: 0.1,
    aoMinY: -0.72,
    aoMaxY: 0.01,
    aoStrength: 0.32,
  });
  const bankE = facetAndColor(bankEastRaw, "#C1AA90", {
    jitter: [0.06, 0.04, 0.04],
    colorVariance: 0.1,
    aoMinY: -0.72,
    aoMaxY: 0.01,
    aoStrength: 0.32,
  });
  bankWestRaw.dispose();
  bankEastRaw.dispose();
  const riverBanks = mergeColoredGeometries([bankW, bankE]);
  bankW.dispose();
  bankE.dispose();

  const bedRaw = buildRibbon(
    (z) => riverCenterX(z) - riverHalfW + 0.36,
    -0.72,
    (z) => riverCenterX(z) + riverHalfW - 0.36,
    -0.72,
  );
  const riverBed = facetAndColor(bedRaw, "#233C4B", {
    jitter: [0.04, 0.06, 0.04],
    colorVariance: 0.12,
  });
  bedRaw.dispose();

  // Concrete road bridge crossing the river along South Avenue (z = BRIDGE_Z)
  const bridgeLen = BRIDGE_SPAN_X[1] - BRIDGE_SPAN_X[0]; // ~9.4m
  const bridgeMidX = (BRIDGE_SPAN_X[0] + BRIDGE_SPAN_X[1]) / 2;
  const bridgeParts: THREE.BufferGeometry[] = [
    // Concrete girder slab over water
    transformed(createChamferedBox(bridgeLen, 0.36, 4.3, 0.04, 1), [bridgeMidX, 0.14, BRIDGE_Z]),
    // Two side concrete parapet walls
    transformed(createChamferedBox(bridgeLen, 0.48, 0.24, 0.02, 1), [bridgeMidX, 0.56, BRIDGE_Z - 2.02]),
    transformed(createChamferedBox(bridgeLen, 0.48, 0.24, 0.02, 1), [bridgeMidX, 0.56, BRIDGE_Z + 2.02]),
    // Under-deck longitudinal haunch beams
    transformed(createChamferedBox(bridgeLen - 0.6, 0.22, 0.35, 0.02, 1), [bridgeMidX, -0.08, BRIDGE_Z - 1.55]),
    transformed(createChamferedBox(bridgeLen - 0.6, 0.22, 0.35, 0.02, 1), [bridgeMidX, -0.08, BRIDGE_Z + 1.55]),
    // Riverbed piers creating downstream wake turbulence
    transformed(createChamferedBox(0.75, 1.05, 3.8, 0.04, 1), [BRIDGE_CENTER_X - 1.35, -0.34, BRIDGE_Z]),
    transformed(createChamferedBox(0.75, 1.05, 3.8, 0.04, 1), [BRIDGE_CENTER_X + 1.35, -0.34, BRIDGE_Z]),
    // Bank abutments
    transformed(createChamferedBox(1.1, 0.85, 4.4, 0.03, 1), [BRIDGE_SPAN_X[0] + 0.4, -0.18, BRIDGE_Z]),
    transformed(createChamferedBox(1.1, 0.85, 4.4, 0.03, 1), [BRIDGE_SPAN_X[1] - 0.4, -0.18, BRIDGE_Z]),
  ];
  // Bridge concrete parapet pilasters & top steel handrail bars
  for (let bx = BRIDGE_SPAN_X[0] + 0.55; bx <= BRIDGE_SPAN_X[1] - 0.5; bx += 1.65) {
    for (const sz of [-2.02, 2.02]) {
      bridgeParts.push(
        transformed(createChamferedBox(0.24, 0.68, 0.3, 0.02, 1), [bx, 0.66, BRIDGE_Z + sz]),
      );
    }
  }
  const riverBridge = mergeGeometries(bridgeParts);
  bridgeParts.forEach((p) => p.dispose());

  // Full interconnected two-lane asphalt road loop + bridge roadway + campus spurs
  const ewCenterX = (x0: number, x1: number) => (x0 + x1) / 2;
  const nsSpanLen = ROADS.southZ - ROADS.northZ;
  const nsMidZ = (ROADS.northZ + ROADS.southZ) / 2;
  const hospSpurLen = Math.max(4.0, ROADS.southZ - (ASSET_POS.hospital[2] + 3.8));
  const evApronLen = Math.max(3.2, (ASSET_POS.evHub[2] - 2.6) - ROADS.southZ);

  const roadSurface = mergeGeometries([
    // North Boulevard (z = ROADS.northZ)
    transformed(
      new THREE.PlaneGeometry(ROADS.rightEdgeX - ROADS.northLeftX, 3.4),
      [ewCenterX(ROADS.northLeftX, ROADS.rightEdgeX), 0.005, ROADS.northZ],
      [-Math.PI / 2, 0, 0],
    ),
    // Central Cross Avenue (z = ROADS.midZ)
    transformed(
      new THREE.PlaneGeometry(ROADS.rightEdgeX - ROADS.midLeftX, 3.4),
      [ewCenterX(ROADS.midLeftX, ROADS.rightEdgeX), 0.006, ROADS.midZ],
      [-Math.PI / 2, 0, 0],
    ),
    // South Avenue + River Bridge span (z = ROADS.southZ)
    transformed(
      new THREE.PlaneGeometry(ROADS.rightEdgeX - ROADS.southLeftX, 3.4),
      [ewCenterX(ROADS.southLeftX, ROADS.rightEdgeX), 0.006, ROADS.southZ],
      [-Math.PI / 2, 0, 0],
    ),
    // Elevated bridge asphalt strip cleanly seated atop the concrete deck
    transformed(new THREE.PlaneGeometry(bridgeLen - 0.1, 3.45), [bridgeMidX, 0.32, BRIDGE_Z], [-Math.PI / 2, 0, 0]),
    // West Spine Street
    transformed(new THREE.PlaneGeometry(3.2, nsSpanLen), [ROADS.westX, 0.004, nsMidZ], [-Math.PI / 2, 0, 0]),
    // East Spine Street
    transformed(new THREE.PlaneGeometry(3.2, nsSpanLen), [ROADS.eastX, 0.004, nsMidZ], [-Math.PI / 2, 0, 0]),
    // Outer East Perimeter Loop
    transformed(new THREE.PlaneGeometry(3.2, nsSpanLen), [ROADS.outerX, 0.004, nsMidZ], [-Math.PI / 2, 0, 0]),
    // Hospital South Ambulance Spur & EV Hub entrance apron
    transformed(
      new THREE.PlaneGeometry(3.0, hospSpurLen),
      [ASSET_POS.hospital[0] + 0.15, 0.004, ROADS.southZ - hospSpurLen / 2],
      [-Math.PI / 2, 0, 0],
    ),
    transformed(
      new THREE.PlaneGeometry(3.2, evApronLen),
      [ASSET_POS.evHub[0], 0.004, ROADS.southZ + evApronLen / 2],
      [-Math.PI / 2, 0, 0],
    ),
    // SE Solar Greenhouse driveway connecting South Ave cleanly to the conservatory yard
    transformed(
      new THREE.PlaneGeometry(3.2, Math.max(3.0, EXPANSION_PLOTS[2].center[2] - 2.6 - ROADS.southZ)),
      [EXPANSION_PLOTS[2].center[0], 0.004, (ROADS.southZ + EXPANSION_PLOTS[2].center[2] - 2.6) / 2],
      [-Math.PI / 2, 0, 0],
    ),
  ]);

  // Raised concrete sidewalks / curbs along non-intersection road spans
  const curbParts: THREE.BufferGeometry[] = [];
  const addEWCurb = (x0: number, x1: number, zCenter: number) => {
    const w = x1 - x0;
    if (w < 0.6) return;
    const cx = (x0 + x1) / 2;
    curbParts.push(
      transformed(new THREE.BoxGeometry(w, 0.09, 0.42), [cx, 0.045, zCenter - 1.91]),
      transformed(new THREE.BoxGeometry(w, 0.09, 0.42), [cx, 0.045, zCenter + 1.91]),
    );
  };
  const addNSCurb = (z0: number, z1: number, xCenter: number) => {
    const len = z1 - z0;
    if (len < 0.6) return;
    const cz = (z0 + z1) / 2;
    curbParts.push(
      transformed(new THREE.BoxGeometry(0.42, 0.09, len), [xCenter - 1.81, 0.045, cz]),
      transformed(new THREE.BoxGeometry(0.42, 0.09, len), [xCenter + 1.81, 0.045, cz]),
    );
  };

  for (const zRoad of [ROADS.northZ, ROADS.midZ]) {
    addEWCurb(zRoad === ROADS.northZ ? ROADS.northLeftX : ROADS.midLeftX, ROADS.westX - 1.9, zRoad);
    addEWCurb(ROADS.westX + 1.9, ROADS.eastX - 1.9, zRoad);
    addEWCurb(ROADS.eastX + 1.9, ROADS.outerX - 1.9, zRoad);
  }
  // South Avenue curbs (broken cleanly around bridge span & intersections)
  addEWCurb(ROADS.southLeftX, BRIDGE_SPAN_X[0], ROADS.southZ);
  addEWCurb(BRIDGE_SPAN_X[1], ROADS.westX - 1.9, ROADS.southZ);
  addEWCurb(ROADS.westX + 1.9, ROADS.eastX - 1.9, ROADS.southZ);
  addEWCurb(ROADS.eastX + 1.9, ROADS.outerX - 1.9, ROADS.southZ);

  for (const xRoad of [ROADS.westX, ROADS.eastX, ROADS.outerX]) {
    addNSCurb(ROADS.northZ + 2.0, ROADS.midZ - 2.0, xRoad);
    addNSCurb(ROADS.midZ + 2.0, ROADS.southZ - 2.0, xRoad);
  }
  // West Riverbank Park scenic promenade walkway connecting Bridge approach -> West Expansion Plot
  const westParkX = EXPANSION_PLOTS[1].center[0];
  curbParts.push(
    transformed(new THREE.BoxGeometry(1.4, 0.055, 29.0), [westParkX + 3.2, 0.028, 3.0]),
    transformed(new THREE.BoxGeometry(5.6, 0.055, 1.4), [westParkX + 0.8, 0.028, ROADS.southZ - 3.6]),
  );

  // 3D Streetlight poles + cantilevered cobra arms & park benches along curbs
  const streetLightParts: THREE.BufferGeometry[] = [];
  const streetPoolParts: THREE.BufferGeometry[] = [];
  const addLamp = (px: number, pz: number, armX: number, armZ: number, baseY = 0.09) => {
    curbParts.push(
      transformed(new THREE.CylinderGeometry(0.055, 0.08, 0.16, 8), [px, baseY + 0.08, pz]),
      transformed(new THREE.CylinderGeometry(0.035, 0.05, 2.28, 8), [px, baseY + 1.22, pz]),
      createStrut(
        new THREE.Vector3(px, baseY + 2.28, pz),
        new THREE.Vector3(px + armX, baseY + 2.42, pz + armZ),
        0.024,
        6,
      ),
      transformed(createChamferedBox(0.32, 0.08, 0.2, 0.015, 1), [px + armX, baseY + 2.43, pz + armZ]),
    );
    streetLightParts.push(
      transformed(createChamferedBox(0.28, 0.075, 0.18, 0.01, 1), [px + armX, baseY + 2.38, pz + armZ]),
    );
    streetPoolParts.push(
      transformed(new THREE.PlaneGeometry(3.8, 3.8), [px + armX, baseY + 0.035, pz + armZ], [-Math.PI / 2, 0, 0]),
    );
  };
  const ewLampXs = [
    ROADS.westX - 8.5,
    ROADS.westX + 5.5,
    ROADS.eastX - 6.0,
    ROADS.eastX + 5.5,
    ROADS.outerX - 5.5,
  ];
  for (const x of ewLampXs) {
    addLamp(x, ROADS.northZ - 1.92, 0, 0.55);
    addLamp(x, ROADS.midZ + 1.92, 0, -0.55);
    addLamp(x, ROADS.southZ - 1.92, 0, 0.55);
  }
  for (const z of [ROADS.northZ + 6.0, ROADS.northZ + 12.5, ROADS.midZ + 6.5, ROADS.midZ + 14.5]) {
    addLamp(ROADS.westX - 1.82, z, 0.52, 0);
    addLamp(ROADS.eastX + 1.82, z, -0.52, 0);
    addLamp(ROADS.outerX - 1.82, z, 0.52, 0);
  }
  // West Riverbank park promenade lamps + Bridge deck approach lamps
  addLamp(westParkX + 3.9, -4.0, -0.45, 0, 0.05);
  addLamp(westParkX + 3.9, 13.5, -0.45, 0, 0.05);
  addLamp(BRIDGE_SPAN_X[0] + 1.6, BRIDGE_Z - 2.02, 0, 0.45, 0.65);
  addLamp(BRIDGE_SPAN_X[1] - 1.6, BRIDGE_Z + 2.02, 0, -0.45, 0.65);
  // Concrete park benches in west riverbank park & greenways
  for (const [bx, bz, rotY] of [
    [westParkX + 1.8, -8.5, 0.35],
    [westParkX + 2.2, 15.0, -0.25],
    [ROADS.westX + 4.5, ROADS.southZ + 3.4, 0],
    [ROADS.eastX + 5.0, ROADS.southZ + 3.4, 0],
  ] as [number, number, number][]) {
    curbParts.push(
      transformed(createChamferedBox(1.15, 0.14, 0.42, 0.02, 1), [bx, 0.28, bz], [0, rotY, 0]),
      transformed(createChamferedBox(0.12, 0.26, 0.36, 0.01, 1), [bx - 0.42, 0.13, bz], [0, rotY, 0]),
      transformed(createChamferedBox(0.12, 0.26, 0.36, 0.01, 1), [bx + 0.42, 0.13, bz], [0, rotY, 0]),
    );
  }
  const roadCurbs = mergeGeometries(curbParts);
  curbParts.forEach((p) => p.dispose());
  const roadStreetlights = mergeGeometries(streetLightParts);
  streetLightParts.forEach((p) => p.dispose());
  const roadStreetlightPools = mergeGeometries(streetPoolParts);
  streetPoolParts.forEach((p) => p.dispose());

  // Dashed white centerlines & zebra crosswalks at every intersection + bridge deck
  const markParts: THREE.BufferGeometry[] = [];
  const xStops = [ROADS.westX, ROADS.eastX, ROADS.outerX];
  const zStops = [ROADS.northZ, ROADS.midZ, ROADS.southZ];
  for (const zRoad of zStops) {
    const startX =
      zRoad === ROADS.southZ
        ? ROADS.southLeftX + 1.0
        : zRoad === ROADS.northZ
          ? ROADS.northLeftX + 1.0
          : ROADS.midLeftX + 1.0;
    for (let x = startX; x <= ROADS.outerX - 1.2; x += 2.5) {
      if (xStops.some((xs) => Math.abs(x - xs) < 2.2)) continue;
      const yLift = zRoad === BRIDGE_Z && x >= BRIDGE_SPAN_X[0] && x <= BRIDGE_SPAN_X[1] ? 0.318 : 0.0;
      markParts.push(
        transformed(new THREE.PlaneGeometry(1.2, 0.14), [x, yLift, zRoad], [-Math.PI / 2, 0, 0]),
      );
    }
  }
  for (const xRoad of xStops) {
    for (let z = ROADS.northZ + 1.5; z <= ROADS.southZ - 1.5; z += 2.5) {
      if (zStops.some((zs) => Math.abs(z - zs) < 2.2)) continue;
      markParts.push(
        transformed(new THREE.PlaneGeometry(0.14, 1.2), [xRoad, 0, z], [-Math.PI / 2, 0, 0]),
      );
    }
  }
  for (const ix of [ROADS.westX, ROADS.eastX]) {
    for (const iz of [ROADS.northZ, ROADS.midZ, ROADS.southZ]) {
      for (let s = -1.1; s <= 1.1; s += 0.44) {
        markParts.push(
          transformed(new THREE.PlaneGeometry(0.22, 0.85), [ix - 2.15, 0, iz + s], [-Math.PI / 2, 0, 0]),
          transformed(new THREE.PlaneGeometry(0.22, 0.85), [ix + 2.15, 0, iz + s], [-Math.PI / 2, 0, 0]),
          transformed(new THREE.PlaneGeometry(0.85, 0.22), [ix + s, 0, iz - 2.15], [-Math.PI / 2, 0, 0]),
          transformed(new THREE.PlaneGeometry(0.85, 0.22), [ix + s, 0, iz + 2.15], [-Math.PI / 2, 0, 0]),
        );
      }
    }
  }
  const roadMarkings = mergeGeometries(markParts);
  markParts.forEach((p) => p.dispose());

  // 40+ stylized low-poly trees across spacious outer greenbelts, river meadow park, and campuses
  const treePlacements: [number, number, number][] = [
    // West riverbank park meadow (generously clear of river & W-04 expansion plot)
    [-TERRAIN_HALF_W + 2.5, -29.0, 1.2], [-TERRAIN_HALF_W + 3.2, -18.5, 1.1],
    [-TERRAIN_HALF_W + 2.8, -7.5, 1.25], [-TERRAIN_HALF_W + 3.2, 2.5, 1.05],
    [-TERRAIN_HALF_W + 3.0, 17.0, 1.15], [-TERRAIN_HALF_W + 3.5, 28.5, 1.25],
    [-33.0, 29.5, 1.1], [-26.5, 29.0, 1.05], [-21.0, 27.5, 1.0],
    [-38.5, -24.0, 1.0], [-36.0, -13.0, 1.05], [-31.5, -1.5, 0.95],
    [-28.0, 15.5, 1.05], [-26.0, -2.5, 0.9],
    // North & East green margins (outside roads & pads)
    [-30.5, -31.5, 1.1], [-15.5, -31.5, 1.05], [-9.5, -26.5, 0.95], [14.0, -30.5, 1.1],
    [40.5, -30.0, 1.2], [40.8, -19.5, 1.05], [40.8, -9.0, 1.15], [40.8, 2.5, 1.1],
    [40.8, 13.5, 1.05], [40.5, 24.5, 1.2], [39.5, 31.0, 1.15],
    [16.0, 29.5, 1.1], [-5.5, 29.0, 1.05], [-12.0, 28.5, 1.0],
    // Inner green buffers between campuses
    [-23.5, -16.2, 0.9], [-22.5, -3.5, 0.95], [-6.2, 16.5, 0.9],
    [12.5, -16.0, 0.9], [19.5, 16.5, 0.92], [12.5, 16.5, 0.95],
  ];
  const trunkParts: THREE.BufferGeometry[] = [];
  const foliageParts: THREE.BufferGeometry[] = [];
  for (const [tx, tz, sc] of treePlacements) {
    const t = createStylizedTree(sc, true);
    trunkParts.push(transformed(t.trunks, [tx, 0, tz]));
    foliageParts.push(transformed(t.foliage, [tx, 0, tz]));
    t.trunks.dispose();
    t.foliage.dispose();
  }
  const terrainTreeTrunks = mergeColoredGeometries(trunkParts);
  const terrainTrees = mergeColoredGeometries(foliageParts);
  trunkParts.forEach((p) => p.dispose());
  foliageParts.forEach((p) => p.dispose());

  // 02 Substation Yard (02_substation_yard.png) — 7.0 x 7.0 at [-6.5, 0, -9.0]
  const substationPad = mergeGeometries([
    transformed(createChamferedBox(7.0, 0.24, 7.0, 0.04, 2), [0, 0, 0]),
    // Raised inner transformer plinth pad
    transformed(createChamferedBox(2.5, 0.14, 2.5, 0.03, 2), [0, 0.19, 0.05]),
  ]);
  const substationCyanTrim = createCyanPadBorder(7.0, 7.0, 0.25, 0.24, 0.075);

  const fenceParts: THREE.BufferGeometry[] = [];
  const meshPanelParts: THREE.BufferGeometry[] = [];
  const fHalf = 3.32;
  const fH = 1.25;
  for (let i = -3; i <= 3; i++) {
    const p = i * 1.106;
    const coords: [number, number, number, number][] = [
      [p, -fHalf, 0, -0.2],
      [p, fHalf, 0, 0.2],
      [-fHalf, p, -0.2, 0],
      [fHalf, p, 0.2, 0],
    ];
    for (const [fx, fz, ox, oz] of coords) {
      fenceParts.push(
        transformed(new THREE.CylinderGeometry(0.04, 0.045, fH, 8), [fx, fH / 2, fz]),
      );
      fenceParts.push(
        createStrut(
          new THREE.Vector3(fx, fH, fz),
          new THREE.Vector3(fx + ox, fH + 0.26, fz + oz),
          0.024,
          6,
        ),
      );
    }
  }
  // Top & bottom rails + 2 barbed-wire strands on outriggers
  for (const ry of [0.08, fH]) {
    fenceParts.push(
      transformed(new THREE.CylinderGeometry(0.025, 0.025, fHalf * 2, 8), [0, ry, -fHalf], [0, 0, Math.PI / 2]),
      transformed(new THREE.CylinderGeometry(0.025, 0.025, fHalf * 2, 8), [0, ry, fHalf], [0, 0, Math.PI / 2]),
      transformed(new THREE.CylinderGeometry(0.025, 0.025, fHalf * 2, 8), [-fHalf, ry, 0], [Math.PI / 2, 0, 0]),
      transformed(new THREE.CylinderGeometry(0.025, 0.025, fHalf * 2, 8), [fHalf, ry, 0], [Math.PI / 2, 0, 0]),
    );
  }
  for (const [dy, dOut] of [[0.14, 0.11], [0.25, 0.2]] as [number, number][]) {
    fenceParts.push(
      transformed(new THREE.CylinderGeometry(0.01, 0.01, fHalf * 2 + 0.4, 6), [0, fH + dy, -fHalf - dOut], [0, 0, Math.PI / 2]),
      transformed(new THREE.CylinderGeometry(0.01, 0.01, fHalf * 2 + 0.4, 6), [0, fH + dy, fHalf + dOut], [0, 0, Math.PI / 2]),
      transformed(new THREE.CylinderGeometry(0.01, 0.01, fHalf * 2 + 0.4, 6), [-fHalf - dOut, fH + dy, 0], [Math.PI / 2, 0, 0]),
      transformed(new THREE.CylinderGeometry(0.01, 0.01, fHalf * 2 + 0.4, 6), [fHalf + dOut, fH + dy, 0], [Math.PI / 2, 0, 0]),
    );
  }
  // Double front gate center frame & vertical stiles
  fenceParts.push(
    transformed(new THREE.CylinderGeometry(0.032, 0.032, fH, 8), [-0.04, fH / 2, fHalf]),
    transformed(new THREE.CylinderGeometry(0.032, 0.032, fH, 8), [0.04, fH / 2, fHalf]),
    transformed(new THREE.BoxGeometry(2.15, 0.05, 0.04), [0, fH * 0.52, fHalf]),
  );
  // Chain-link mesh planes on all 4 sides
  meshPanelParts.push(
    transformed(new THREE.PlaneGeometry(fHalf * 2, fH - 0.1), [0, fH / 2, -fHalf]),
    transformed(new THREE.PlaneGeometry(fHalf * 2, fH - 0.1), [0, fH / 2, fHalf]),
    transformed(new THREE.PlaneGeometry(fHalf * 2, fH - 0.1), [-fHalf, fH / 2, 0], [0, Math.PI / 2, 0]),
    transformed(new THREE.PlaneGeometry(fHalf * 2, fH - 0.1), [fHalf, fH / 2, 0], [0, Math.PI / 2, 0]),
  );
  const perimeterFence = mergeGeometries(fenceParts);
  const perimeterFenceMesh = mergeGeometries(meshPanelParts);
  fenceParts.forEach((p) => p.dispose());
  meshPanelParts.forEach((p) => p.dispose());

  // Gantry lattice towers, cross-truss, busbars, switchgear pedestals & control cabinets
  const gantryParts: THREE.BufferGeometry[] = [];
  const insulatorParts: THREE.BufferGeometry[] = [];
  const clampGlowParts: THREE.BufferGeometry[] = [];
  const subInsulator = createPorcelainBushing(0.56, 0.072, 5);

  // Two tall rear gantry towers + tapered lattice spires + lightning rods
  for (const gx of [-2.35, 2.35]) {
    gantryParts.push(transformed(createLatticeTower(0.62, 0.42, 3.35, 5, 0.045), [gx, 0, -2.25]));
    gantryParts.push(transformed(createLatticeTower(0.42, 0.08, 1.05, 2, 0.035), [gx, 3.35, -2.25]));
    gantryParts.push(transformed(new THREE.CylinderGeometry(0.012, 0.028, 0.55, 8), [gx, 4.65, -2.25]));
  }
  // Open lattice horizontal cross-truss beam connecting the 2 towers
  gantryParts.push(
    transformed(createLatticeTower(0.36, 0.36, 4.7, 6, 0.035), [-2.35, 3.38, -2.25], [0, 0, -Math.PI / 2]),
  );

  // 3 hanging porcelain insulator strings + sagging jumper lines + central breaker bay
  for (const ix of [-1.4, 0, 1.4]) {
    insulatorParts.push(transformed(subInsulator, [ix, 2.7, -2.25]));
    const sag = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ix, 2.7, -2.25),
      new THREE.Vector3(ix, 2.22, -1.65),
      new THREE.Vector3(ix, 2.15, -1.05),
    ]);
    gantryParts.push(new THREE.TubeGeometry(sag, 14, 0.022, 6, false));
    // Central breaker pedestal & insulator
    gantryParts.push(transformed(createChamferedBox(0.32, 1.48, 0.32, 0.02, 2), [ix, 0.74, -1.05]));
    insulatorParts.push(transformed(subInsulator, [ix, 1.48, -1.05]));
    clampGlowParts.push(transformed(new THREE.CylinderGeometry(0.065, 0.065, 0.07, 10), [ix, 2.08, -1.05]));
  }
  // Horizontal breaker cross-beam
  gantryParts.push(transformed(createChamferedBox(3.4, 0.16, 0.24, 0.02, 2), [0, 1.45, -1.05]));

  // Left & right 3-phase switchgear cabinets (flanking the central transformer) with 3 porcelain bushings each
  for (const sx of [-1.85, 1.85]) {
    gantryParts.push(transformed(createChamferedBox(0.85, 1.38, 1.55, 0.03, 2), [sx, 0.69, 0.1]));
    for (const bz of [-0.45, 0.1, 0.65]) {
      insulatorParts.push(transformed(subInsulator, [sx, 1.38, bz]));
      clampGlowParts.push(transformed(new THREE.CylinderGeometry(0.06, 0.06, 0.06, 10), [sx, 1.97, bz]));
    }
  }
  // Overhead rigid tubular busbars linking central breaker bay & flanking switchgear
  for (const bz of [-0.45, 0.1, 0.65]) {
    gantryParts.push(
      transformed(new THREE.CylinderGeometry(0.024, 0.024, 3.7, 8), [0, 1.98, bz], [0, 0, Math.PI / 2]),
    );
  }
  for (const ix of [-1.4, 0, 1.4]) {
    gantryParts.push(
      transformed(new THREE.CylinderGeometry(0.022, 0.022, 1.72, 8), [ix, 2.06, -0.2], [Math.PI / 2, 0, 0]),
    );
  }

  // Front control cabinets + status LEDs + protective corner bollards
  for (const cx of [-1.65, 1.65]) {
    gantryParts.push(transformed(createChamferedBox(0.78, 1.15, 0.52, 0.03, 2), [cx, 0.575, 2.35]));
    gantryParts.push(transformed(createChamferedBox(0.84, 0.06, 0.58, 0.01, 1), [cx, 1.16, 2.35]));
    clampGlowParts.push(transformed(new THREE.BoxGeometry(0.22, 0.08, 0.04), [cx, 0.92, 2.62]));
  }
  // Entrance safety bollards & ground perimeter copper bus bar strip
  for (const bx of [-1.35, 1.35]) {
    gantryParts.push(transformed(new THREE.CylinderGeometry(0.08, 0.08, 0.78, 10), [bx, 0.39, fHalf + 0.25]));
  }
  gantryParts.push(
    transformed(createChamferedBox(5.6, 0.04, 0.08, 0.005, 1), [0, 0.15, 2.15]),
  );
  subInsulator.dispose();
  const gantryBusbars = mergeGeometries(gantryParts);
  const substationInsulators = mergeGeometries(insulatorParts);
  const substationClampGlow = mergeGeometries(clampGlowParts);
  gantryParts.forEach((p) => p.dispose());
  insulatorParts.forEach((p) => p.dispose());
  clampGlowParts.forEach((p) => p.dispose());

  // 03 Transformer 1MVA (03_transformer_1mva.png) — 2.8 x 2.4 inside substation yard
  const createOctaTank = (w: number, h: number, d: number, chamfer = 0.24) => {
    const hw = w / 2, hd = d / 2, c = Math.min(chamfer, hw * 0.45, hd * 0.45);
    const shape = new THREE.Shape();
    shape.moveTo(-hw + c, -hd);
    shape.lineTo(hw - c, -hd);
    shape.lineTo(hw, -hd + c);
    shape.lineTo(hw, hd - c);
    shape.lineTo(hw - c, hd);
    shape.lineTo(-hw + c, hd);
    shape.lineTo(-hw, hd - c);
    shape.lineTo(-hw, -hd + c);
    shape.closePath();
    const g = new THREE.ExtrudeGeometry(shape, { depth: h, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    g.center();
    g.computeVertexNormals();
    return g;
  };

  const bushingBase = createPorcelainBushing(0.62, 0.082, 5);
  const txParts: THREE.BufferGeometry[] = [
    // Heavy C-channel steel skids under tank
    transformed(createChamferedBox(2.05, 0.14, 0.18, 0.02, 1), [0, 0.21, -0.58]),
    transformed(createChamferedBox(2.05, 0.14, 0.18, 0.02, 1), [0, 0.21, 0.58]),
    // Octagonal-chamfered main heavy steel tank
    transformed(createOctaTank(2.24, 1.66, 1.44, 0.24), [0, 1.11, 0]),
    // Side vertical & horizontal structural stiffening ribs
    transformed(createChamferedBox(2.34, 1.56, 0.11, 0.015, 1), [0, 1.11, -0.34]),
    transformed(createChamferedBox(2.34, 1.56, 0.11, 0.015, 1), [0, 1.11, 0.34]),
    transformed(createChamferedBox(2.32, 0.1, 1.05, 0.015, 1), [0, 1.58, 0]),
    transformed(createChamferedBox(2.32, 0.1, 1.05, 0.015, 1), [0, 0.64, 0]),
    // Bolted octagonal top cover flange + inspection hatch + lifting lugs
    transformed(createOctaTank(2.42, 0.11, 1.62, 0.26), [0, 1.99, 0]),
    transformed(createChamferedBox(0.46, 0.06, 0.54, 0.01, 1), [-0.66, 2.07, 0.05]),
    // Drain & oil valves on sides
    transformed(new THREE.CylinderGeometry(0.06, 0.06, 0.14, 6), [-1.16, 0.45, 0], [0, 0, Math.PI / 2]),
    transformed(new THREE.CylinderGeometry(0.06, 0.06, 0.14, 6), [1.16, 0.45, 0], [0, 0, Math.PI / 2]),
    // Overhead cylindrical conservator drum + flat bolted end caps + support brackets + breather pipe
    transformed(new THREE.CylinderGeometry(0.32, 0.32, 1.62, 18, 1), [0, 2.66, -0.44], [0, 0, Math.PI / 2]),
    transformed(new THREE.CylinderGeometry(0.35, 0.35, 0.05, 18), [-0.82, 2.66, -0.44], [0, 0, Math.PI / 2]),
    transformed(new THREE.CylinderGeometry(0.35, 0.35, 0.05, 18), [0.82, 2.66, -0.44], [0, 0, Math.PI / 2]),
    transformed(new THREE.CylinderGeometry(0.11, 0.11, 0.12, 8), [-0.35, 2.98, -0.44]),
    transformed(createChamferedBox(0.09, 0.56, 0.12, 0.01, 1), [-0.52, 2.32, -0.44]),
    transformed(createChamferedBox(0.09, 0.56, 0.12, 0.01, 1), [0.52, 2.32, -0.44]),
    // Buchholz relay pipe + top cross-header pipe
    transformed(new THREE.CylinderGeometry(0.045, 0.045, 0.45, 10), [0, 2.26, -0.22], [Math.PI / 3, 0, 0]),
    transformed(new THREE.CylinderGeometry(0.05, 0.05, 1.15, 10), [0, 2.18, -0.02], [0, 0, Math.PI / 2]),
  ];
  for (const [lx, lz] of [[-0.95, -0.58], [0.95, -0.58], [-0.95, 0.58], [0.95, 0.58]]) {
    txParts.push(transformed(createChamferedBox(0.1, 0.16, 0.1, 0.01, 1), [lx, 2.08, lz]));
  }
  const txBushingParts: THREE.BufferGeometry[] = [];
  const arresterBase = createPorcelainBushing(0.42, 0.055, 4);
  for (const bx of [-0.58, 0, 0.58]) {
    txBushingParts.push(transformed(bushingBase, [bx, 2.04, 0.42]));
    // Neighboring HV surge arrester column
    txBushingParts.push(transformed(arresterBase, [bx, 2.04, -0.06]));
    // Metal base collar & top terminal stud
    txParts.push(transformed(new THREE.CylinderGeometry(0.11, 0.13, 0.08, 10), [bx, 2.08, 0.42]));
    txParts.push(transformed(new THREE.CylinderGeometry(0.025, 0.025, 0.14, 8), [bx, 2.7, 0.42]));
    txParts.push(transformed(new THREE.CylinderGeometry(0.08, 0.09, 0.06, 10), [bx, 2.08, -0.06]));
  }
  // Front analog temperature gauge dial + side tap-changer control box
  txParts.push(
    transformed(new THREE.CylinderGeometry(0.18, 0.18, 0.08, 16), [-0.88, 1.38, 0.76], [Math.PI / 2, 0, 0]),
    transformed(createChamferedBox(0.22, 0.65, 0.48, 0.02, 1), [1.22, 1.08, 0]),
  );
  bushingBase.dispose();
  arresterBase.dispose();
  const transformerBody = mergeGeometries(txParts);
  const transformerBushings = mergeGeometries(txBushingParts);
  txParts.forEach((p) => p.dispose());
  txBushingParts.forEach((p) => p.dispose());

  // 3 distinct radiator fin banks on front (+Z) and back (-Z), matching 03_transformer_1mva.png
  const finParts: THREE.BufferGeometry[] = [];
  for (const bankX of [-0.66, 0, 0.66]) {
    for (const sideZ of [-1, 1]) {
      // 7 thin vertical cooling plates per bank
      for (let p = -3; p <= 3; p += 1) {
        finParts.push(
          transformed(
            new THREE.BoxGeometry(0.028, 1.32, 0.36),
            [bankX + p * 0.072, 1.12, sideZ * 0.94],
          ),
        );
      }
      // Top & bottom oil collector manifolds + feeder pipes into tank + forced-air cooling fan shrouds
      for (const hy of [1.72, 0.52]) {
        finParts.push(
          transformed(
            new THREE.CylinderGeometry(0.075, 0.075, 0.48, 10),
            [bankX, hy, sideZ * 0.94],
            [0, 0, Math.PI / 2],
          ),
        );
        finParts.push(
          transformed(
            new THREE.CylinderGeometry(0.055, 0.055, 0.28, 8),
            [bankX, hy, sideZ * 0.78],
            [Math.PI / 2, 0, 0],
          ),
        );
      }
      finParts.push(
        transformed(new THREE.CylinderGeometry(0.19, 0.19, 0.09, 14), [bankX, 1.12, sideZ * 1.15], [Math.PI / 2, 0, 0]),
        transformed(new THREE.CylinderGeometry(0.05, 0.05, 0.12, 10), [bankX, 1.12, sideZ * 1.17], [Math.PI / 2, 0, 0]),
      );
    }
  }
  const radiatorFins = mergeGeometries(finParts);
  finParts.forEach((p) => p.dispose());

  // Glowing thermal core nestled right behind the 3 front/rear radiator fin banks
  const windingGlow = mergeGeometries([
    transformed(createChamferedBox(1.88, 1.18, 0.1, 0.02, 1), [0, 1.12, 0.73]),
    transformed(createChamferedBox(1.88, 1.18, 0.1, 0.02, 1), [0, 1.12, -0.73]),
  ]);

  const warningRing = new THREE.TorusGeometry(1.72, 0.065, 16, 64);

  // 04 Utility Tie (04_utility_tie.png) — 5.0 x 4.0 at [-7.5, 0, -15.5]
  const utilityPad = mergeGeometries([
    transformed(createChamferedBox(5.0, 0.22, 4.0, 0.04, 2), [0, 0.11, 0]),
  ]);
  const utilityCyanTrim = createCyanPadBorder(5.0, 4.0, 0.23, 0.22, 0.065);

  const pylonParts: THREE.BufferGeometry[] = [];
  const u4InsParts: THREE.BufferGeometry[] = [];
  const discInsulator = createPorcelainBushing(0.42, 0.06, 4);

  const addCrossArmTruss = (px: number, y: number, z: number, span: number) => {
    const hs = span * 0.5;
    const h = 0.22;
    const d = 0.16;
    for (const sz of [-d, d]) {
      pylonParts.push(
        createStrut(new THREE.Vector3(px - hs, y, z), new THREE.Vector3(px + hs, y, z), 0.024, 6),
        createStrut(new THREE.Vector3(px - hs, y, z), new THREE.Vector3(px - hs * 0.45, y + h, z + sz), 0.022, 6),
        createStrut(new THREE.Vector3(px + hs, y, z), new THREE.Vector3(px + hs * 0.45, y + h, z + sz), 0.022, 6),
        createStrut(new THREE.Vector3(px - hs * 0.45, y + h, z + sz), new THREE.Vector3(px + hs * 0.45, y + h, z + sz), 0.024, 6),
      );
    }
  };

  for (const px of [-1.32, 1.32]) {
    const pz = -0.55;
    // 4 concrete/steel footing pedestals
    for (const [fx, fz] of [[-0.5, -0.5], [0.5, -0.5], [-0.5, 0.5], [0.5, 0.5]]) {
      pylonParts.push(transformed(createChamferedBox(0.18, 0.12, 0.18, 0.015, 1), [px + fx, 0.28, pz + fz]));
    }
    // Tapered lattice tower body + open lattice pyramid peak
    pylonParts.push(transformed(createLatticeTower(1.06, 0.36, 3.65, 6, 0.042), [px, 0.22, pz]));
    pylonParts.push(transformed(createLatticeTower(0.36, 0.03, 0.72, 2, 0.032), [px, 3.87, pz]));
    // 2 main cross-arm truss tiers + top peak arm
    addCrossArmTruss(px, 2.75, pz, 2.1);
    addCrossArmTruss(px, 3.45, pz, 1.7);
    addCrossArmTruss(px, 3.88, pz, 1.15);
    // Hanging brown porcelain insulator strings on lower 2 cross-arm tiers
    for (const cx of [-0.95, 0.95]) {
      u4InsParts.push(transformed(discInsulator, [px + cx, 2.33, pz]));
    }
    for (const cx of [-0.78, 0.78]) {
      u4InsParts.push(transformed(discInsulator, [px + cx, 3.03, pz]));
    }
  }

  // Incoming overhead catenary lines extending backward (-Z) + jumper cables down to switchgear
  for (const [startX, startY, endX] of [
    [-2.27, 2.33, -0.52],
    [-0.37, 2.33, 0.0],
    [0.37, 2.33, 0.0],
    [2.27, 2.33, 0.52],
  ]) {
    const inCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(startX, startY, -0.55),
      new THREE.Vector3(startX, startY - 0.18, -1.45),
      new THREE.Vector3(startX, startY + 0.05, -2.35),
    ]);
    pylonParts.push(new THREE.TubeGeometry(inCurve, 12, 0.018, 6, false));

    const dropCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(startX, startY, -0.55),
      new THREE.Vector3((startX + endX) * 0.5, 1.75, 0.25),
      new THREE.Vector3(endX, 1.56, 0.88),
    ]);
    pylonParts.push(new THREE.TubeGeometry(dropCurve, 16, 0.02, 6, false));
    // Aviation marker ball on incoming line span
    pylonParts.push(transformed(new THREE.SphereGeometry(0.11, 10, 8), [startX, startY - 0.12, -1.6]));
  }

  // Ground-mounted step-down switchgear / transformer unit at [0, 0.22, 1.02]
  pylonParts.push(transformed(createChamferedBox(1.55, 0.98, 0.92, 0.035, 2), [0, 0.71, 1.02]));
  pylonParts.push(transformed(createChamferedBox(1.66, 0.08, 1.02, 0.02, 1), [0, 1.22, 1.02]));
  // 3 front vertical rib modules
  for (const rx of [-0.46, 0, 0.46]) {
    pylonParts.push(transformed(createChamferedBox(0.24, 0.72, 0.1, 0.015, 1), [rx, 0.72, 1.5]));
  }
  // Left-side cooling radiator fins
  for (let f = -0.32; f <= 0.32; f += 0.13) {
    pylonParts.push(transformed(new THREE.BoxGeometry(0.18, 0.68, 0.03), [-0.86, 0.72, 1.02 + f]));
  }
  // Right-side breaker control cabinet
  pylonParts.push(transformed(createChamferedBox(0.36, 0.62, 0.46, 0.02, 1), [0.95, 0.53, 1.02]));

  // 6 brown porcelain bushings on top of switchgear unit
  for (const bx of [-0.52, 0, 0.52]) {
    u4InsParts.push(transformed(discInsulator, [bx, 1.24, 0.84], [-0.14, 0, 0]));
    u4InsParts.push(transformed(discInsulator, [bx, 1.24, 1.2]));
  }

  discInsulator.dispose();
  const transmissionPylons = mergeGeometries(pylonParts);
  const utilityInsulators = mergeGeometries(u4InsParts);
  pylonParts.forEach((p) => p.dispose());
  u4InsParts.forEach((p) => p.dispose());

  const utilityBreaker = mergeGeometries([
    transformed(new THREE.CylinderGeometry(0.11, 0.13, 0.16, 12), [0, 0.08, 0]),
    transformed(new THREE.SphereGeometry(0.11, 12, 10), [0, 0.16, 0]),
  ]);

  // 05 Solar Array (05_solar_array.png) — 11.0 x 6.5 at [4.0, 0, -14.5]
  const solarPad = createChamferedBox(11.0, 0.22, 6.5, 0.04, 2);
  const solarCyanTrim = createCyanPadBorder(11.0, 6.5, 0.23, 0.24, 0.07);

  const frameParts: THREE.BufferGeometry[] = [];
  const panelParts: THREE.BufferGeometry[] = [];
  const tilt = Math.PI / 5.6; // ~32 deg south-facing tilt (+Z down)

  for (let row = 0; row < 2; row++) {
    const rz = -1.65 + row * 3.3;
    // Continuous horizontal purlin beams spanning the 4 tables
    frameParts.push(
      transformed(createChamferedBox(10.1, 0.09, 0.1, 0.015, 1), [0, 0.85, rz + 0.58]),
      transformed(createChamferedBox(10.1, 0.09, 0.1, 0.015, 1), [0, 1.62, rz - 0.62]),
    );

    for (let col = 0; col < 4; col++) {
      const cx = -3.82 + col * 2.55;
      // Square steel A-frame legs, footing baseplates & diagonal braces
      for (const sx of [-0.88, 0.88]) {
        frameParts.push(
          transformed(createChamferedBox(0.24, 0.05, 0.24, 0.01, 1), [cx + sx, 0.245, rz + 0.58]),
          transformed(createChamferedBox(0.24, 0.05, 0.24, 0.01, 1), [cx + sx, 0.245, rz - 0.62]),
          transformed(createChamferedBox(0.11, 0.68, 0.11, 0.01, 1), [cx + sx, 0.56, rz + 0.58]),
          transformed(createChamferedBox(0.11, 1.44, 0.11, 0.01, 1), [cx + sx, 0.94, rz - 0.62]),
          createStrut(
            new THREE.Vector3(cx + sx, 0.34, rz + 0.58),
            new THREE.Vector3(cx + sx, 1.54, rz - 0.62),
            0.036,
            6,
          ),
        );
      }
      // Aluminum rack backing frame + raised perimeter bezel
      frameParts.push(
        transformed(createChamferedBox(2.38, 0.08, 2.48, 0.02, 1), [cx, 1.24, rz], [tilt, 0, 0]),
      );
      // 2 side-by-side silicon PV modules per table
      const localTop = new THREE.Vector3(0, 0.055, 0).applyAxisAngle(new THREE.Vector3(1, 0, 0), tilt);
      for (const mx of [-0.57, 0.57]) {
        panelParts.push(
          transformed(
            new THREE.BoxGeometry(1.1, 0.032, 2.34),
            [cx + mx + localTop.x, 1.24 + localTop.y, rz + localTop.z],
            [tilt, 0, 0],
          ),
        );
      }
    }
  }
  // Central combiner / inverter housing, twin side string inverter skids & surface-mounted conduit runs
  frameParts.push(
    transformed(createChamferedBox(1.18, 0.78, 0.68, 0.035, 2), [0, 0.61, 0]),
    transformed(createChamferedBox(1.26, 0.08, 0.76, 0.015, 1), [0, 1.02, 0]),
    transformed(createChamferedBox(0.55, 0.66, 0.48, 0.02, 1), [-1.25, 0.55, 0]),
    transformed(createChamferedBox(0.55, 0.66, 0.48, 0.02, 1), [1.25, 0.55, 0]),
  );
  // Corner solar array protective bollards
  for (const [bx, bz] of [[-5.1, -2.9], [5.1, -2.9], [-5.1, 2.9], [5.1, 2.9]]) {
    frameParts.push(transformed(new THREE.CylinderGeometry(0.06, 0.06, 0.62, 8), [bx, 0.42, bz]));
  }
  for (const [cx, cz] of [[-1.6, -1.0], [1.6, -1.0], [-1.6, 1.0], [1.6, 1.0]]) {
    const cond = createRoundedConduitPath(
      [
        [cx, 0.26, cz],
        [cx * 0.45, 0.26, cz * 0.45],
        [cx * 0.25, 0.26, 0],
      ],
      0.22,
    );
    frameParts.push(new THREE.TubeGeometry(cond, 16, 0.04, 8, false));
  }
  const solarFrames = mergeGeometries(frameParts);
  const pvPanels = mergeGeometries(panelParts);
  frameParts.forEach((p) => p.dispose());
  panelParts.forEach((p) => p.dispose());

  const solarCombinerGlow = mergeGeometries([
    transformed(createChamferedBox(0.76, 0.46, 0.05, 0.015, 1), [0, 0, 0.34]),
    transformed(createChamferedBox(0.76, 0.46, 0.05, 0.015, 1), [0, 0, -0.34]),
  ]);

  // 06 Battery BESS (06_battery_bess.jpg) — 6.5 x 4.5 at [1.5, 0, -8.5]
  // 06 Battery BESS (06_battery_bess.png) — 6.6 x 4.6 at [1.5, 0, -8.5]
  const bessPad = createChamferedBox(6.6, 0.22, 4.6, 0.04, 2);
  const bessCyanTrim = createCyanPadBorder(6.6, 4.6, 0.23, 0.22, 0.065);

  const bessParts: THREE.BufferGeometry[] = [
    // Main ISO container hull + top/bottom corner frame rails
    transformed(createChamferedBox(1.76, 2.18, 3.55, 0.035, 1), [0, 1.34, 0]),
    transformed(createChamferedBox(1.84, 0.12, 3.64, 0.02, 1), [0, 0.28, 0]),
    transformed(createChamferedBox(1.84, 0.12, 3.64, 0.02, 1), [0, 2.42, 0]),
    // Front door frame, vertical locking bars, handles & side junction box + twin conduit pipes
    transformed(createChamferedBox(1.48, 1.88, 0.05, 0.01, 1), [0, 1.32, 1.77]),
    transformed(new THREE.CylinderGeometry(0.022, 0.022, 1.85, 8), [-0.14, 1.32, 1.81]),
    transformed(new THREE.CylinderGeometry(0.022, 0.022, 1.85, 8), [0.14, 1.32, 1.81]),
    transformed(createChamferedBox(0.18, 0.04, 0.06, 0.005, 1), [-0.22, 1.05, 1.82]),
    transformed(createChamferedBox(0.18, 0.04, 0.06, 0.005, 1), [0.22, 1.05, 1.82]),
    transformed(createChamferedBox(0.28, 0.36, 0.14, 0.015, 1), [-0.94, 0.95, 0.05]),
    transformed(new THREE.CylinderGeometry(0.025, 0.025, 0.68, 8), [-0.93, 0.56, 0.0]),
    transformed(new THREE.CylinderGeometry(0.025, 0.025, 0.68, 8), [-0.93, 0.56, 0.1]),
    transformed(createChamferedBox(0.04, 0.22, 0.42, 0.005, 1), [-0.92, 1.48, -0.05]),
    // Rooftop HVAC condenser unit (front-center) + fan housing + coolant pipe + DC cable spine
    transformed(createChamferedBox(1.18, 0.42, 1.15, 0.03, 1), [0, 2.68, 0.75]),
    transformed(new THREE.CylinderGeometry(0.32, 0.34, 0.08, 16), [0, 2.91, 0.75]),
    transformed(new THREE.CylinderGeometry(0.035, 0.035, 2.1, 8), [0, 2.68, 0.75], [0, 0, Math.PI / 2]),
    transformed(createChamferedBox(0.38, 0.1, 1.85, 0.015, 1), [0, 2.52, -0.78]),
    // Exterior DC disconnect switchbox + corner safety bollards
    transformed(createChamferedBox(0.3, 0.44, 0.14, 0.015, 1), [0.94, 1.05, 0.9]),
    transformed(new THREE.CylinderGeometry(0.06, 0.06, 0.65, 8), [-1.12, 0.48, 2.02]),
    transformed(new THREE.CylinderGeometry(0.06, 0.06, 0.65, 8), [1.12, 0.48, 2.02]),
  ];
  // 8 ISO corner castings
  for (const cx of [-0.88, 0.88]) {
    for (const cy of [0.3, 2.4]) {
      for (const cz of [-1.78, 1.78]) {
        bessParts.push(transformed(createChamferedBox(0.18, 0.18, 0.18, 0.015, 1), [cx, cy, cz]));
      }
    }
  }
  // Vertical corrugated ribs along side walls & roof
  for (let r = -5; r <= 5; r++) {
    bessParts.push(
      transformed(createChamferedBox(1.82, 1.88, 0.075, 0.01, 1), [0, 1.35, r * 0.28]),
      transformed(createChamferedBox(1.54, 0.04, 0.075, 0.01, 1), [0, 2.48, r * 0.28]),
    );
  }
  const bessContainer = mergeGeometries(bessParts);
  bessParts.forEach((p) => p.dispose());

  // Louvered intake/exhaust grilles + side conduit pipes + HVAC fan blades
  const ventParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(0.56, 0.04, 0.06, 0.005, 1), [0, 2.94, 0.75]),
    transformed(createChamferedBox(0.04, 0.04, 0.56, 0.005, 1), [0, 2.94, 0.75]),
    transformed(new THREE.CylinderGeometry(0.24, 0.24, 0.09, 14), [0, 2.91, 0.75]),
  ];
  // Front upper louvered slats
  for (let s = 0; s < 5; s++) {
    ventParts.push(
      transformed(createChamferedBox(1.12, 0.055, 0.07, 0.008, 1), [0, 1.82 + s * 0.095, 1.81]),
    );
  }
  // Side upper & lower louvered vents + angled rain drip hoods
  for (const sx of [-0.91, 0.91]) {
    const dir = Math.sign(sx);
    for (const vz of [-1.05, 0.95]) {
      ventParts.push(
        transformed(createChamferedBox(0.11, 0.04, 0.68, 0.008, 1), [sx + dir * 0.03, 2.26, vz]),
      );
      for (let s = 0; s < 4; s++) {
        ventParts.push(
          transformed(createChamferedBox(0.06, 0.05, 0.62, 0.008, 1), [sx, 1.85 + s * 0.09, vz]),
        );
      }
    }
  }
  const bessVents = mergeGeometries(ventParts);
  ventParts.forEach((p) => p.dispose());

  // Segmented vertical SOC indicator bars on each container's front door
  const doorLedParts: THREE.BufferGeometry[] = [];
  for (let seg = 0; seg < 6; seg++) {
    doorLedParts.push(
      transformed(createChamferedBox(0.16, 0.085, 0.05, 0.01, 1), [0, -0.26 + seg * 0.11, 0]),
    );
  }
  const bessDoorLed = mergeGeometries(doorLedParts);
  doorLedParts.forEach((p) => p.dispose());
  const bessSocBar = createChamferedBox(0.48, 2.9, 0.3, 0.05, 2);
  const bessSocHousing = createChamferedBox(0.66, 3.05, 0.46, 0.06, 2);

  // 07 Hospital Tier 1 (07_hospital_tier1.png) — 8.0 x 7.0 at [-6.0, 0, 3.5]
  const hospitalPad = createChamferedBox(8.0, 0.24, 7.0, 0.04, 2);
  const hospitalCyanTrim = createCyanPadBorder(8.0, 7.0, 0.25, 0.24, 0.07);

  const hospParts: THREE.BufferGeometry[] = [
    // 3-story central tower + floor-slab ledges + parapet roof rim
    transformed(createChamferedBox(3.15, 3.72, 4.45, 0.04, 1), [0.15, 2.1, -0.45]),
    transformed(createChamferedBox(3.32, 0.1, 4.62, 0.015, 1), [0.15, 1.44, -0.45]),
    transformed(createChamferedBox(3.32, 0.1, 4.62, 0.015, 1), [0.15, 2.66, -0.45]),
    transformed(createChamferedBox(3.32, 0.14, 4.62, 0.015, 1), [0.15, 3.98, -0.45]),
    // 2-story left wing + floor ledge + parapet rim
    transformed(createChamferedBox(2.35, 2.55, 3.85, 0.04, 1), [-2.55, 1.515, -0.55]),
    transformed(createChamferedBox(2.48, 0.1, 3.98, 0.015, 1), [-2.55, 1.44, -0.55]),
    transformed(createChamferedBox(2.48, 0.12, 3.98, 0.015, 1), [-2.55, 2.8, -0.55]),
    // 1-story front-left wing + parapet
    transformed(createChamferedBox(2.45, 1.28, 1.85, 0.04, 1), [-2.15, 0.88, 1.85]),
    transformed(createChamferedBox(2.58, 0.1, 1.98, 0.015, 1), [-2.15, 1.54, 1.85]),
    // 2-story right wing (supports telecom tower) + parapet
    transformed(createChamferedBox(2.05, 2.65, 3.95, 0.04, 1), [2.55, 1.565, -0.55]),
    transformed(createChamferedBox(2.18, 0.1, 4.08, 0.015, 1), [2.55, 1.44, -0.55]),
    transformed(createChamferedBox(2.18, 0.12, 4.08, 0.015, 1), [2.55, 2.9, -0.55]),
    // Front ambulance canopy portico + 2 square columns + curved architectural roof ribs & bollards
    transformed(createChamferedBox(2.55, 0.18, 1.65, 0.02, 1), [0.15, 1.42, 2.45]),
    transformed(createChamferedBox(2.65, 0.08, 0.14, 0.01, 1), [0.15, 1.54, 3.22]),
    transformed(createChamferedBox(0.22, 1.18, 0.22, 0.015, 1), [-0.88, 0.83, 3.08]),
    transformed(createChamferedBox(0.22, 1.18, 0.22, 0.015, 1), [1.18, 0.83, 3.08]),
    transformed(new THREE.CylinderGeometry(0.07, 0.07, 0.56, 8), [-1.15, 0.52, 3.28]),
    transformed(new THREE.CylinderGeometry(0.07, 0.07, 0.56, 8), [1.45, 0.52, 3.28]),
    // Vertical architectural mullions across central tower & wings
    transformed(createChamferedBox(0.1, 2.35, 0.08, 0.01, 1), [-0.55, 2.65, 1.8]),
    transformed(createChamferedBox(0.1, 2.35, 0.08, 0.01, 1), [0.85, 2.65, 1.8]),
    transformed(createChamferedBox(0.08, 2.1, 0.08, 0.01, 1), [-2.55, 1.9, 1.4]),
    transformed(createChamferedBox(0.08, 2.1, 0.08, 0.01, 1), [2.55, 1.9, 1.45]),
    // Penthouse stair bulkhead in front of helipad
    transformed(createChamferedBox(1.38, 0.56, 0.95, 0.03, 1), [0.15, 4.3, 1.1]),
    // 4 left-wing rooftop HVAC condenser units + circular fan shrouds
    transformed(createChamferedBox(0.68, 0.34, 0.68, 0.02, 1), [-2.95, 3.0, -1.55]),
    transformed(new THREE.CylinderGeometry(0.22, 0.22, 0.08, 12), [-2.95, 3.19, -1.55]),
    transformed(createChamferedBox(0.68, 0.34, 0.68, 0.02, 1), [-2.15, 3.0, -1.55]),
    transformed(new THREE.CylinderGeometry(0.22, 0.22, 0.08, 12), [-2.15, 3.19, -1.55]),
    transformed(createChamferedBox(0.68, 0.34, 0.68, 0.02, 1), [-2.95, 3.0, -0.75]),
    transformed(new THREE.CylinderGeometry(0.22, 0.22, 0.08, 12), [-2.95, 3.19, -0.75]),
    transformed(createChamferedBox(0.68, 0.34, 0.68, 0.02, 1), [-2.15, 3.0, -0.75]),
    transformed(new THREE.CylinderGeometry(0.22, 0.22, 0.08, 12), [-2.15, 3.19, -0.75]),
    // 4 short steel/concrete helipad support pillars on 3-story roof
    transformed(createChamferedBox(0.2, 0.32, 0.2, 0.01, 1), [-0.85, 4.18, -1.75]),
    transformed(createChamferedBox(0.2, 0.32, 0.2, 0.01, 1), [1.15, 4.18, -1.75]),
    transformed(createChamferedBox(0.2, 0.32, 0.2, 0.01, 1), [-0.85, 4.18, 0.15]),
    transformed(createChamferedBox(0.2, 0.32, 0.2, 0.01, 1), [1.15, 4.18, 0.15]),
    // ---- HIGH-DETAIL ADDITIONS ----
    // Decorative cornice along parapet edges of central tower (4 sides)
    transformed(createChamferedBox(3.42, 0.16, 0.14, 0.015, 1), [0.15, 4.06, -2.7]),
    transformed(createChamferedBox(3.42, 0.16, 0.14, 0.015, 1), [0.15, 4.06, 1.8]),
    transformed(createChamferedBox(0.14, 0.16, 4.72, 0.015, 1), [-1.56, 4.06, -0.45]),
    transformed(createChamferedBox(0.14, 0.16, 4.72, 0.015, 1), [1.86, 4.06, -0.45]),
    // Cornice on left wing parapet
    transformed(createChamferedBox(2.62, 0.14, 0.14, 0.015, 1), [-2.55, 2.94, -2.47]),
    transformed(createChamferedBox(2.62, 0.14, 0.14, 0.015, 1), [-2.55, 2.94, 1.38]),
    transformed(createChamferedBox(0.14, 0.14, 4.13, 0.015, 1), [-3.86, 2.94, -0.55]),
    transformed(createChamferedBox(0.14, 0.14, 4.13, 0.015, 1), [-1.24, 2.94, -0.55]),
    // Cornice on right wing parapet
    transformed(createChamferedBox(2.32, 0.14, 0.14, 0.015, 1), [2.55, 3.04, -2.52]),
    transformed(createChamferedBox(2.32, 0.14, 0.14, 0.015, 1), [2.55, 3.04, 1.43]),
    transformed(createChamferedBox(0.14, 0.14, 4.36, 0.015, 1), [1.39, 3.04, -0.55]),
    transformed(createChamferedBox(0.14, 0.14, 4.36, 0.015, 1), [3.71, 3.04, -0.55]),
    // Entrance portico steps + landing at ambulance canopy front
    transformed(createChamferedBox(2.35, 0.14, 1.35, 0.01, 1), [0.15, 0.08, 3.65]),
    transformed(createChamferedBox(2.15, 0.14, 1.15, 0.01, 1), [0.15, 0.24, 3.95]),
    // Entrance ramp (ADA compliant slope) at left of canopy
    transformed(createChamferedBox(1.2, 0.12, 2.6, 0.02, 1), [-1.15, 0.07, 3.95]),
    // Fire escape ladder on rear-left of central tower
    transformed(createChamferedBox(0.12, 3.72, 0.1, 0.01, 1), [-1.62, 2.1, -2.7]),
    // Fire escape landings (3 floors)
    transformed(createChamferedBox(0.62, 0.06, 0.5, 0.005, 1), [-1.62, 1.55, -2.95]),
    transformed(createChamferedBox(0.62, 0.06, 0.5, 0.005, 1), [-1.62, 2.55, -2.95]),
    transformed(createChamferedBox(0.62, 0.06, 0.5, 0.005, 1), [-1.62, 3.62, -2.95]),
    // Fire escape diagonal braces
    createStrut(new THREE.Vector3(-1.62, 0.0, -2.7), new THREE.Vector3(-1.5, 1.2, -2.95), 0.018, 4),
    createStrut(new THREE.Vector3(-1.62, 1.2, -2.7), new THREE.Vector3(-1.5, 2.4, -2.95), 0.018, 4),
    createStrut(new THREE.Vector3(-1.62, 2.4, -2.7), new THREE.Vector3(-1.5, 3.6, -2.95), 0.018, 4),
    // Balcony railings on tower 2nd & 3rd floor front facade
    transformed(createChamferedBox(2.15, 0.06, 0.12, 0.01, 1), [0.15, 2.05, 1.86]),
    transformed(createChamferedBox(2.15, 0.06, 0.12, 0.01, 1), [0.15, 3.22, 1.86]),
    transformed(createChamferedBox(0.12, 0.06, 0.12, 0.01, 1), [-0.92, 2.05, 1.86]),
    transformed(createChamferedBox(0.12, 0.06, 0.12, 0.01, 1), [1.22, 2.05, 1.86]),
    transformed(createChamferedBox(0.12, 0.06, 0.12, 0.01, 1), [-0.92, 3.22, 1.86]),
    transformed(createChamferedBox(0.12, 0.06, 0.12, 0.01, 1), [1.22, 3.22, 1.86]),
    // Vertical balcony posts
    ...[-0.92, -0.46, 0.0, 0.46, 0.92].flatMap((ox) => [
      transformed(createChamferedBox(0.04, 0.45, 0.04, 0.005, 1), [ox, 2.27, 1.86]),
      transformed(createChamferedBox(0.04, 0.45, 0.04, 0.005, 1), [ox, 3.44, 1.86]),
    ]),
    // Rooftop mechanical penthouse (enclosed equipment room behind helipad)
    transformed(createChamferedBox(2.2, 0.85, 1.8, 0.02, 1), [0.15, 4.725, -1.5]),
    transformed(createChamferedBox(2.35, 0.08, 1.95, 0.015, 1), [0.15, 5.15, -1.5]),
    transformed(createChamferedBox(0.45, 0.6, 0.45, 0.01, 1), [-0.85, 5.0, -2.2]),
    transformed(createChamferedBox(0.45, 0.6, 0.45, 0.01, 1), [1.15, 5.0, -2.2]),
    transformed(createChamferedBox(0.45, 0.6, 0.45, 0.01, 1), [-0.85, 5.0, -0.8]),
    transformed(createChamferedBox(0.45, 0.6, 0.45, 0.01, 1), [1.15, 5.0, -0.8]),
    // Rooftop ventilation stacks + fresh-air intakes
    transformed(new THREE.CylinderGeometry(0.28, 0.28, 0.45, 12), [-0.45, 5.0, -1.5]),
    transformed(new THREE.CylinderGeometry(0.28, 0.28, 0.45, 12), [0.75, 5.0, -1.5]),
    transformed(createChamferedBox(0.6, 0.18, 0.6, 0.015, 1), [-0.45, 5.0, -1.5]),
    transformed(createChamferedBox(0.6, 0.18, 0.6, 0.015, 1), [0.75, 5.0, -1.5]),
    // Emergency stair door on rooftop penthouse rear
    transformed(createChamferedBox(0.05, 0.5, 0.7, 0.005, 1), [0.15, 4.85, -2.4]),
  ];
  const hospitalBuilding = mergeGeometries(hospParts);
  hospParts.forEach((p) => p.dispose());

  // 3D recessed dark-slate ribbon windows & entrance doors (separate material for crisp contrast)
  const winParts: THREE.BufferGeometry[] = [
    // Central tower front 2nd & 3rd floor ribbon windows + ground entrance glass doors
    transformed(new THREE.BoxGeometry(2.45, 0.56, 0.08), [0.15, 2.05, 1.78]),
    transformed(new THREE.BoxGeometry(2.45, 0.56, 0.08), [0.15, 3.22, 1.78]),
    transformed(new THREE.BoxGeometry(1.55, 0.88, 0.08), [0.15, 0.72, 1.78]),
    // Left 2-story wing front & side ribbon windows
    transformed(new THREE.BoxGeometry(1.75, 0.54, 0.08), [-2.55, 2.05, 1.38]),
    transformed(new THREE.BoxGeometry(0.08, 0.54, 2.85), [-3.74, 2.05, -0.55]),
    transformed(new THREE.BoxGeometry(0.08, 0.54, 2.85), [-3.74, 0.88, -0.55]),
    // Front-left 1-story wing wrap windows
    transformed(new THREE.BoxGeometry(1.85, 0.52, 0.08), [-2.15, 0.88, 2.78]),
    transformed(new THREE.BoxGeometry(0.08, 0.52, 1.25), [-3.39, 0.88, 1.85]),
    // Right 2-story wing front & side ribbon windows
    transformed(new THREE.BoxGeometry(1.48, 0.54, 0.08), [2.55, 2.05, 1.43]),
    transformed(new THREE.BoxGeometry(1.48, 0.54, 0.08), [2.55, 0.88, 1.43]),
    transformed(new THREE.BoxGeometry(0.08, 0.54, 2.85), [3.59, 2.05, -0.55]),
    transformed(new THREE.BoxGeometry(0.08, 0.54, 2.85), [3.59, 0.88, -0.55]),
  ];
  const hospitalWindows = mergeGeometries(winParts);
  winParts.forEach((p) => p.dispose());

  // Bold 3D Red Cross on front facade
  const hospitalCross = mergeGeometries([
    transformed(createChamferedBox(0.95, 0.32, 0.14, 0.02, 1), [0.15, 3.25, 1.82]),
    transformed(createChamferedBox(0.32, 0.95, 0.14, 0.02, 1), [0.15, 3.25, 1.82]),
  ]);

  // Detailed entrance canopy with recessed soffit lighting + automatic door frames
  const hospitalEntrance = mergeGeometries([
    // Canopy roof slab + fascia
    transformed(createChamferedBox(3.4, 0.12, 2.2, 0.02, 1), [0.15, 1.52, 2.75]),
    transformed(createChamferedBox(3.55, 0.08, 2.35, 0.015, 1), [0.15, 1.62, 2.82]),
    // Recessed soffit panels (3 strips)
    transformed(createChamferedBox(0.06, 0.04, 1.85, 0.005, 1), [-0.95, 1.545, 3.0]),
    transformed(createChamferedBox(0.06, 0.04, 1.85, 0.005, 1), [0.15, 1.545, 3.0]),
    transformed(createChamferedBox(0.06, 0.04, 1.85, 0.005, 1), [1.25, 1.545, 3.0]),
    // Automatic sliding door frames (double doors)
    transformed(createChamferedBox(0.04, 0.85, 0.05, 0.005, 1), [-0.45, 0.92, 1.86]),
    transformed(createChamferedBox(0.04, 0.85, 0.05, 0.005, 1), [0.75, 0.92, 1.86]),
    transformed(createChamferedBox(1.18, 0.04, 0.05, 0.005, 1), [0.15, 1.77, 1.86]),
    // Door glass panels
    transformed(new THREE.BoxGeometry(0.52, 0.72, 0.02), [-0.45, 0.92, 1.885]),
    transformed(new THREE.BoxGeometry(0.52, 0.72, 0.02), [0.75, 0.92, 1.885]),
    // Bollards flanking entrance
    transformed(new THREE.CylinderGeometry(0.06, 0.06, 0.72, 8), [-1.55, 0.36, 3.6]),
    transformed(new THREE.CylinderGeometry(0.06, 0.06, 0.72, 8), [1.85, 0.36, 3.6]),
  ]);
  hospitalEntrance.name = "hospital_entrance";

  // Landscaping around hospital: ornamental trees, shrubs, benches, bike rack
  const hospitalLandscape = mergeColoredGeometries([
    // Ornamental trees flanking entrance (2 each side)
    ...[-1.6, 1.9].flatMap((tx) =>
      [-2.8, 2.8].map((tz) => {
        const t = createStylizedTree(0.55, true);
        return [transformed(t.foliage, [tx, 0.3, tz]), transformed(t.trunks, [tx, 0, tz])];
      }),
    ).flat(),
    // Low shrub hedges along front facade
    transformed(createChamferedBox(2.6, 0.18, 0.5, 0.02, 1), [-1.15, 0.1, 1.9]),
    transformed(createChamferedBox(2.6, 0.18, 0.5, 0.02, 1), [2.95, 0.1, -1.9]),
    // Bench at entrance plaza
    transformed(createChamferedBox(1.1, 0.14, 0.42, 0.02, 1), [-2.35, 0.28, 4.2]),
    transformed(createChamferedBox(0.1, 0.3, 0.36, 0.01, 1), [-2.75, 0.12, 4.2]),
    transformed(createChamferedBox(0.1, 0.3, 0.36, 0.01, 1), [-1.95, 0.12, 4.2]),
    // Bike rack near entrance
    ...[-0.25, 0.25].map((bx) =>
      transformed(new THREE.TorusGeometry(0.08, 0.015, 6, 14), [bx, 0.08, 4.35], [Math.PI / 2, 0, 0]),
    ),
    // Emergency access lane markings (hatched)
    transformed(createChamferedBox(0.1, 0.02, 3.0, 0.005, 1), [-0.85, 0.03, 5.2]),
    transformed(createChamferedBox(0.1, 0.02, 3.0, 0.005, 1), [1.15, 0.03, 5.2]),
  ]);
  hospitalLandscape.name = "hospital_landscaping";

  // Helipad perimeter safety lights (8 around the helipad edge)
  const hospitalHelipadLights = mergeGeometries([
    ...[
      [-1.28, -1.18], [1.28, -1.18], [-1.28, 1.18], [1.28, 1.18],
      [-2.35, 0], [2.35, 0], [0, -2.25], [0, 2.25],
    ].map(([lx, lz]) =>
      transformed(
        new THREE.CylinderGeometry(0.05, 0.05, 0.18, 8),
        [0.15 + lx, 4.46, -0.8 + lz],
      ),
    ),
  ]);
  hospitalHelipadLights.name = "hospital_helipad_lights";

  // Raised square rooftop helipad deck with textured 'H'
  const helipadPad = createChamferedBox(2.55, 0.16, 2.35, 0.03, 1);

  // Rear-right lattice telecom tower with 3 sector antennas, 2 microwave dishes & spire
  const telecomParts: THREE.BufferGeometry[] = [
    createLatticeTower(0.88, 0.34, 3.15, 5, 0.042),
    transformed(createChamferedBox(0.16, 0.68, 0.1, 0.015, 1), [0.34, 2.85, 0]),
    transformed(createChamferedBox(0.16, 0.68, 0.1, 0.015, 1), [-0.34, 2.85, 0]),
    transformed(createChamferedBox(0.1, 0.68, 0.16, 0.015, 1), [0, 2.85, 0.34]),
    transformed(
      new THREE.CylinderGeometry(0.28, 0.28, 0.1, 14),
      [0.36, 2.1, 0.1],
      [0, 0, Math.PI / 2],
    ),
    transformed(
      new THREE.CylinderGeometry(0.24, 0.24, 0.1, 14),
      [-0.36, 1.75, -0.1],
      [0, 0, Math.PI / 2],
    ),
    transformed(new THREE.CylinderGeometry(0.02, 0.04, 1.05, 8), [0, 3.68, 0]),
  ];
  const telecomTower = mergeGeometries(telecomParts);
  telecomParts.forEach((p) => p.dispose());

  // 08 Dedicated Generator (08_dedicated_generator.png) — 3.4 x 2.4 at [0.2, 0, 5.2]
  const generatorPad = createChamferedBox(3.4, 0.22, 2.4, 0.04, 2);
  const generatorCyanTrim = createCyanPadBorder(3.4, 2.4, 0.23, 0.2, 0.06);

  const genParts: THREE.BufferGeometry[] = [
    // Acoustic enclosure body + top roof rim
    transformed(createChamferedBox(2.85, 1.62, 1.82, 0.04, 1), [0, 1.24, 0]),
    transformed(createChamferedBox(2.94, 0.1, 1.9, 0.02, 1), [0, 2.05, 0]),
    // Front access door + hinges + handle + control bay frame
    transformed(createChamferedBox(0.92, 1.26, 0.06, 0.015, 1), [0.56, 1.15, 0.92]),
    transformed(createChamferedBox(0.12, 0.06, 0.04, 0.005, 1), [0.98, 1.56, 0.96]),
    transformed(createChamferedBox(0.12, 0.06, 0.04, 0.005, 1), [0.98, 0.74, 0.96]),
    transformed(createChamferedBox(0.48, 0.98, 0.06, 0.015, 1), [-0.38, 1.12, 0.92]),
    // Fuel fill cap & upper front vent frame
    transformed(new THREE.CylinderGeometry(0.08, 0.08, 0.08, 10), [-0.42, 0.76, 0.96], [Math.PI / 2, 0, 0]),
    transformed(createChamferedBox(0.36, 0.24, 0.06, 0.01, 1), [-1.05, 1.72, 0.92]),
    // Rooftop cylindrical exhaust silencer muffler + end caps + curved intake & angled tailpipe
    transformed(new THREE.CylinderGeometry(0.22, 0.22, 1.18, 18), [-0.28, 2.38, -0.18], [0, 0, Math.PI / 2]),
    transformed(new THREE.CylinderGeometry(0.24, 0.24, 0.05, 18), [-0.88, 2.38, -0.18], [0, 0, Math.PI / 2]),
    transformed(new THREE.CylinderGeometry(0.24, 0.24, 0.05, 18), [0.32, 2.38, -0.18], [0, 0, Math.PI / 2]),
    transformed(new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.32, 2.38, -0.18),
        new THREE.Vector3(0.55, 2.36, -0.18),
        new THREE.Vector3(0.55, 2.08, -0.18),
      ]), 10, 0.075, 8, false
    )),
    transformed(new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(-0.88, 2.38, -0.18),
        new THREE.Vector3(-1.08, 2.42, -0.18),
        new THREE.Vector3(-1.18, 2.68, -0.18),
      ]), 10, 0.07, 8, false
    )),
    // Rain flapper cap on exhaust tailpipe & tall vertical beacon mast pole at rear-right
    transformed(createChamferedBox(0.18, 0.04, 0.16, 0.01, 1), [-1.22, 2.74, -0.18], [0, 0, 0.22]),
    transformed(new THREE.CylinderGeometry(0.032, 0.04, 0.96, 10), [1.15, 2.54, -0.62]),
    // Exterior fuel tank level sight-gauge manifold on rear
    transformed(createChamferedBox(0.64, 0.42, 0.16, 0.02, 1), [-0.25, 0.86, -0.96]),
  ];
  // 8 ISO corner castings
  for (const cx of [-1.42, 1.42]) {
    for (const cy of [0.46, 2.05]) {
      for (const cz of [-0.91, 0.91]) {
        genParts.push(transformed(createChamferedBox(0.16, 0.16, 0.16, 0.015, 1), [cx, cy, cz]));
      }
    }
  }
  // Vertical corrugated ribs on right end of front/rear walls
  for (const rx of [1.12, 1.24]) {
    genParts.push(
      transformed(createChamferedBox(0.05, 1.46, 0.04, 0.008, 1), [rx, 1.24, 0.92]),
      transformed(createChamferedBox(0.05, 1.46, 0.04, 0.008, 1), [rx, 1.24, -0.92]),
    );
  }
  const generatorHousing = mergeGeometries(genParts);
  genParts.forEach((p) => p.dispose());

  // Heavy steel skid base + forklift pocket frames + end radiator louvers + HMI bezel + muffler cradles
  const skidParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(3.06, 0.22, 1.96, 0.02, 1), [0, 0.33, 0]),
    // Forklift pocket dark recesses on front & back
    transformed(new THREE.BoxGeometry(0.42, 0.11, 2.0), [-0.72, 0.32, 0]),
    transformed(new THREE.BoxGeometry(0.42, 0.11, 2.0), [0.72, 0.32, 0]),
    // Front door latch recess + HMI screen bezel
    transformed(createChamferedBox(0.14, 0.12, 0.04, 0.005, 1), [0.22, 1.15, 0.96]),
    transformed(createChamferedBox(0.32, 0.22, 0.04, 0.005, 1), [-0.38, 1.38, 0.96]),
    // Muffler support cradles
    transformed(createChamferedBox(0.08, 0.24, 0.32, 0.01, 1), [-0.62, 2.18, -0.18]),
    transformed(createChamferedBox(0.08, 0.24, 0.32, 0.01, 1), [0.06, 2.18, -0.18]),
  ];
  for (let ly = 0.62; ly <= 1.78; ly += 0.12) {
    skidParts.push(
      transformed(new THREE.BoxGeometry(0.07, 0.055, 1.44), [-1.45, ly, 0]),
    );
  }
  const generatorSkid = mergeGeometries(skidParts);
  skidParts.forEach((p) => p.dispose());

  const generatorBeacon = mergeGeometries([
    transformed(new THREE.CylinderGeometry(0.1, 0.12, 0.18, 12), [0, 0.09, 0]),
    transformed(new THREE.SphereGeometry(0.1, 12, 10), [0, 0.18, 0]),
  ]);

  // 09 Homes Block (09_homes_block.png) — 11.6 x 8.8 centered at [9.5, 0, 6.0]
  const homesPadParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(11.6, 0.22, 8.8, 0.04, 2), [0, 0, 0]),
  ];
  // Concrete front walkways from perimeter sidewalk to each of the 6 house porches
  for (let row = 0; row < 2; row++) {
    const wz = row === 0 ? -2.7 : 2.7;
    for (const wx of [-3.0, 0, 3.0]) {
      homesPadParts.push(transformed(createChamferedBox(0.48, 0.04, 1.25, 0.01, 1), [wx, 0.14, wz]));
    }
  }
  const homesPad = mergeGeometries(homesPadParts);
  homesPadParts.forEach((p) => p.dispose());

  const homesCyanTrim = createCyanPadBorder(11.6, 8.8, 0.23, 0.24, 0.07);
  const homesLawn = createChamferedBox(10.2, 0.06, 7.6, 0.02, 1);

  // Wooden picket yard fences & faceted yard trees around the 6 plots
  const fence9Parts: THREE.BufferGeometry[] = [];
  for (const fx of [-4.95, -1.5, 1.5, 4.95]) {
    fence9Parts.push(transformed(new THREE.BoxGeometry(0.06, 0.34, 7.4), [fx, 0.17, 0]));
  }
  fence9Parts.push(
    transformed(new THREE.BoxGeometry(9.9, 0.34, 0.06), [0, 0.17, -3.7]),
    transformed(new THREE.BoxGeometry(9.9, 0.34, 0.06), [0, 0.17, 0]),
    transformed(new THREE.BoxGeometry(9.9, 0.34, 0.06), [0, 0.17, 3.7]),
  );
  const homesYardFences = mergeGeometries(fence9Parts);
  fence9Parts.forEach((p) => p.dispose());

  const yardTreeParts: THREE.BufferGeometry[] = [];
  for (const [tx, tz, sc] of [
    [-4.3, -2.5, 0.55], [-1.5, -2.6, 0.48], [1.5, -2.6, 0.52], [4.3, -2.5, 0.5],
    [-4.3, 2.5, 0.52], [-1.5, 2.6, 0.5], [1.5, 2.6, 0.48], [4.3, 2.5, 0.55],
  ] as [number, number, number][]) {
    const t = createStylizedTree(sc, false);
    yardTreeParts.push(transformed(t.foliage, [tx, 0.25, tz]));
    t.trunks.dispose();
    t.foliage.dispose();
  }
  const homesYardTrees = mergeColoredGeometries(yardTreeParts);
  yardTreeParts.forEach((p) => p.dispose());

  // Detailed 2-story gabled suburban house (origin at y = 1.0 in InstancedMesh)
  const gableShape = new THREE.Shape();
  gableShape.moveTo(-0.95, 0);
  gableShape.lineTo(0.95, 0);
  gableShape.lineTo(0, 0.72);
  gableShape.closePath();
  const gableExtrude = new THREE.ExtrudeGeometry(gableShape, { depth: 1.76, bevelEnabled: false });
  gableExtrude.center();

  const houseParts: THREE.BufferGeometry[] = [
    // Main 2-story body
    transformed(createChamferedBox(1.9, 1.48, 1.8, 0.035, 1), [0, -0.06, 0]),
    // Upper gable triangle wall
    transformed(gableExtrude, [0, 0.98, 0]),
    // Covered front porch deck + steps + bay box window + porch columns
    transformed(createChamferedBox(0.94, 0.14, 0.52, 0.015, 1), [0, -0.73, 1.08]),
    transformed(createChamferedBox(0.62, 0.07, 0.26, 0.01, 1), [0, -0.78, 1.44]),
    transformed(createChamferedBox(0.1, 0.72, 0.1, 0.01, 1), [-0.38, -0.32, 1.24]),
    transformed(createChamferedBox(0.1, 0.72, 0.1, 0.01, 1), [0.38, -0.32, 1.24]),
    transformed(createChamferedBox(0.56, 0.42, 0.16, 0.01, 1), [-0.56, -0.35, 0.94]),
    transformed(createChamferedBox(0.68, 0.12, 0.42, 0.01, 1), [0.15, -0.73, -1.08]),
  ];
  gableExtrude.dispose();
  const houseBody = mergeGeometries(houseParts);
  houseParts.forEach((p) => p.dispose());

  const houseRoofParts: THREE.BufferGeometry[] = [
    transformed(createGabledRoof(1.96, 0.78, 1.88, 0.15), [0, 1.02, 0]),
    transformed(createGabledRoof(1.06, 0.34, 0.62, 0.08), [0, 0.2, 1.08]),
    transformed(createChamferedBox(0.24, 0.65, 0.24, 0.02, 1), [0.55, 1.2, -0.35]),
    transformed(createChamferedBox(0.32, 0.07, 0.32, 0.01, 1), [0.55, 1.54, -0.35]),
  ];
  const houseRoof = mergeGeometries(houseRoofParts);
  houseRoofParts.forEach((p) => p.dispose());

  // 10 School Block (10_school_block.png) — 8.5 x 6.5 at [9.5, 0, -4.5]
  const schoolPad = createChamferedBox(8.5, 0.24, 6.5, 0.04, 2);
  const schoolCyanTrim = createCyanPadBorder(8.5, 6.5, 0.25, 0.22, 0.065);

  const schoolParts: THREE.BufferGeometry[] = [
    // Symmetrical 2-story brick wings + projecting central clock pavilion
    transformed(createChamferedBox(7.6, 2.55, 3.4, 0.04, 1), [0, 1.515, -0.85]),
    transformed(createChamferedBox(2.7, 3.05, 3.85, 0.04, 1), [0, 1.765, -0.72]),
    // Vertical brick pilasters on front facade
    transformed(createChamferedBox(0.22, 2.55, 0.14, 0.01, 1), [-3.55, 1.515, 0.88]),
    transformed(createChamferedBox(0.22, 2.55, 0.14, 0.01, 1), [3.55, 1.515, 0.88]),
    transformed(createChamferedBox(0.24, 3.05, 0.16, 0.01, 1), [-1.22, 1.765, 1.22]),
    transformed(createChamferedBox(0.24, 3.05, 0.16, 0.01, 1), [1.22, 1.765, 1.22]),
  ];
  const schoolBuilding = mergeGeometries(schoolParts);
  schoolParts.forEach((p) => p.dispose());

  // Cream stone trim: plinth, belt course, cornices, portico pediment & columns, clock gable, courtyard fence & flagpole
  const schoolTrimParts: THREE.BufferGeometry[] = [
    // Stone base plinth & mid-story horizontal belt courses
    transformed(createChamferedBox(7.76, 0.18, 3.56, 0.02, 1), [0, 0.33, -0.85]),
    transformed(createChamferedBox(7.76, 0.12, 3.56, 0.015, 1), [0, 1.52, -0.85]),
    transformed(createChamferedBox(2.86, 0.12, 4.0, 0.015, 1), [0, 1.52, -0.72]),
    // Upper stone cornices & parapet coping
    transformed(createChamferedBox(7.92, 0.2, 3.72, 0.025, 1), [0, 2.84, -0.85]),
    transformed(createChamferedBox(2.96, 0.24, 4.12, 0.025, 1), [0, 3.34, -0.72]),
    // Central clock gable housing
    transformed(createChamferedBox(1.12, 0.82, 0.45, 0.03, 1), [0, 3.74, 1.12]),
    transformed(createGabledRoof(1.22, 0.34, 0.52, 0.04), [0, 4.28, 1.12]),
    // Front entrance portico: steps, columns, entablature & triangular pediment
    transformed(createChamferedBox(2.2, 0.2, 0.95, 0.02, 1), [0, 0.34, 1.55]),
    transformed(createChamferedBox(2.2, 0.2, 1.15, 0.02, 1), [0, 1.62, 1.62]),
    transformed(createGabledRoof(2.2, 0.48, 1.15, 0.06), [0, 1.94, 1.62]),
    transformed(new THREE.CylinderGeometry(0.095, 0.115, 1.2, 12), [-0.78, 0.98, 2.02]),
    transformed(new THREE.CylinderGeometry(0.095, 0.115, 1.2, 12), [0.78, 0.98, 2.02]),
    // Rooftop HVAC/exhaust units
    transformed(createChamferedBox(0.72, 0.3, 0.72, 0.02, 1), [-2.55, 3.04, -0.95]),
    transformed(createChamferedBox(0.72, 0.3, 0.72, 0.02, 1), [2.55, 3.04, -0.95]),
    // Courtyard low perimeter stone piers & rails
    transformed(createChamferedBox(2.4, 0.12, 0.12, 0.01, 1), [-2.55, 0.62, 2.65]),
    transformed(createChamferedBox(2.4, 0.12, 0.12, 0.01, 1), [2.55, 0.62, 2.65]),
    transformed(createChamferedBox(0.24, 0.52, 0.24, 0.015, 1), [-3.75, 0.5, 2.65]),
    transformed(createChamferedBox(0.24, 0.52, 0.24, 0.015, 1), [-1.35, 0.5, 2.65]),
    transformed(createChamferedBox(0.24, 0.52, 0.24, 0.015, 1), [1.35, 0.5, 2.65]),
    transformed(createChamferedBox(0.24, 0.52, 0.24, 0.015, 1), [3.75, 0.5, 2.65]),
    // Flagpole in front courtyard + crest banner + rooftop bell cupola
    transformed(new THREE.CylinderGeometry(0.03, 0.04, 2.35, 8), [-1.65, 1.4, 2.05]),
    transformed(createChamferedBox(0.55, 0.34, 0.04, 0.005, 1), [-1.36, 2.38, 2.05]),
    transformed(createChamferedBox(0.68, 0.52, 0.68, 0.02, 1), [0, 3.68, -0.72]),
    transformed(new THREE.ConeGeometry(0.52, 0.42, 4), [0, 4.15, -0.72], [0, Math.PI / 4, 0]),
  ];
  const schoolTrim = mergeGeometries(schoolTrimParts);
  schoolTrimParts.forEach((p) => p.dispose());

  // 3D recessed multi-bay classroom windows & double front entrance doors
  const schoolWinParts: THREE.BufferGeometry[] = [
    // Central pavilion upper triple window + entrance doors
    transformed(new THREE.BoxGeometry(1.45, 0.66, 0.08), [0, 2.22, 1.2]),
    transformed(new THREE.BoxGeometry(1.15, 0.92, 0.08), [0, 0.88, 1.2]),
  ];
  for (const wx of [-3.0, -2.35, -1.7, 1.7, 2.35, 3.0]) {
    schoolWinParts.push(
      transformed(new THREE.BoxGeometry(0.38, 0.62, 0.08), [wx, 2.15, 0.85]),
      transformed(new THREE.BoxGeometry(0.38, 0.62, 0.08), [wx, 0.96, 0.85]),
    );
  }
  for (const wz of [-1.75, -0.85, 0.05]) {
    schoolWinParts.push(
      transformed(new THREE.BoxGeometry(0.08, 0.62, 0.45), [-3.81, 2.15, wz]),
      transformed(new THREE.BoxGeometry(0.08, 0.62, 0.45), [-3.81, 0.96, wz]),
      transformed(new THREE.BoxGeometry(0.08, 0.62, 0.45), [3.81, 2.15, wz]),
      transformed(new THREE.BoxGeometry(0.08, 0.62, 0.45), [3.81, 0.96, wz]),
    );
  }
  const schoolWindows = mergeGeometries(schoolWinParts);
  schoolWinParts.forEach((p) => p.dispose());

  // Faceted low-poly courtyard & rear trees
  const schTreeParts: THREE.BufferGeometry[] = [];
  for (const [tx, tz, sc] of [
    [-3.35, 2.1, 0.72],
    [3.35, 2.1, 0.72],
    [-3.25, -2.7, 0.65],
    [3.25, -2.7, 0.65],
  ] as [number, number, number][]) {
    const t = createStylizedTree(sc, true);
    schTreeParts.push(transformed(t.foliage, [tx, 0.24, tz]));
    t.trunks.dispose();
    t.foliage.dispose();
  }
  const schoolTrees = mergeColoredGeometries(schTreeParts);
  schTreeParts.forEach((p) => p.dispose());

  const schoolClock = new THREE.CylinderGeometry(0.34, 0.34, 0.08, 20);
  schoolClock.rotateX(Math.PI / 2);

  // 11 Cold Storage (11_cold_storage.png) — 7.5 x 6.8 at [14.5, 0, -13.5]
  const coldStoragePad = createChamferedBox(7.5, 0.24, 6.8, 0.04, 2);
  const coldStorageCyanTrim = createCyanPadBorder(7.5, 6.8, 0.25, 0.22, 0.065);

  const warehouseParts: THREE.BufferGeometry[] = [
    // Main insulated cold-storage hall + concrete base skirting
    transformed(createChamferedBox(6.6, 2.8, 4.4, 0.04, 1), [0, 1.64, -0.75]),
    transformed(createChamferedBox(6.72, 0.28, 4.52, 0.02, 1), [0, 0.38, -0.75]),
    // Vertical architectural pilasters on front & side walls
    transformed(createChamferedBox(0.2, 2.8, 0.14, 0.01, 1), [-3.18, 1.64, 1.46]),
    transformed(createChamferedBox(0.2, 2.8, 0.14, 0.01, 1), [0, 1.64, 1.46]),
    transformed(createChamferedBox(0.2, 2.8, 0.14, 0.01, 1), [3.18, 1.64, 1.46]),
    // Left-side personnel door + stoop + side utility box
    transformed(createChamferedBox(0.12, 1.15, 0.65, 0.015, 1), [-3.34, 0.85, 0.15]),
    transformed(createChamferedBox(0.32, 0.12, 0.85, 0.01, 1), [-3.46, 0.3, 0.15]),
    transformed(createChamferedBox(0.24, 0.65, 0.55, 0.02, 1), [3.42, 0.56, 0.35]),
    // Rooftop twin-fan refrigeration condenser unit + exhaust hood + piping + side ammonia receiver drum
    transformed(createChamferedBox(1.38, 0.44, 1.08, 0.03, 1), [1.35, 3.68, -0.75]),
    transformed(createChamferedBox(0.75, 0.32, 0.75, 0.02, 1), [-1.65, 3.62, -0.65]),
    transformed(new THREE.CylinderGeometry(0.04, 0.04, 0.75, 8), [1.85, 3.55, -0.2], [Math.PI / 2, 0, 0]),
    transformed(new THREE.CylinderGeometry(0.28, 0.28, 1.45, 14), [3.55, 0.78, -0.95], [Math.PI / 2, 0, 0]),
  ];
  const warehouseBody = mergeGeometries(warehouseParts);
  warehouseParts.forEach((p) => p.dispose());

  const warehouseRoof = createGabledRoof(6.8, 0.72, 4.6, 0.22);

  // Dark-slate trim: dock rubber seals, roll-up doors, vents, rooftop fans & truck wheels/windshields
  const whTrimParts: THREE.BufferGeometry[] = [
    // Louvered vent & rooftop condenser fan shrouds
    transformed(new THREE.BoxGeometry(0.08, 0.52, 0.58), [-3.32, 0.92, -1.75]),
    transformed(new THREE.CylinderGeometry(0.24, 0.24, 0.08, 14), [1.05, 3.92, -0.75]),
    transformed(new THREE.CylinderGeometry(0.24, 0.24, 0.08, 14), [1.65, 3.92, -0.75]),
  ];
  const whWinParts: THREE.BufferGeometry[] = [
    // Side clerestory ribbon windows & front dock office glazing
    transformed(new THREE.BoxGeometry(0.09, 0.42, 1.48), [-3.32, 2.52, -1.65]),
    transformed(new THREE.BoxGeometry(0.09, 0.42, 1.48), [-3.32, 2.52, 0.15]),
    transformed(new THREE.BoxGeometry(1.1, 0.42, 0.08), [0, 2.58, 1.49]),
    transformed(new THREE.BoxGeometry(0.75, 0.62, 0.08), [2.55, 1.65, 1.49]),
  ];
  const warehouseWindows = mergeGeometries(whWinParts);
  whWinParts.forEach((p) => p.dispose());

  const truckParts: THREE.BufferGeometry[] = [];
  for (const tx of [-1.45, 1.45]) {
    // Dock bumper seal frame, overhead rain canopy hood & corrugated roll-up door
    whTrimParts.push(
      transformed(createChamferedBox(1.88, 1.88, 0.22, 0.02, 1), [tx, 1.18, 1.52]),
      transformed(createChamferedBox(2.04, 0.1, 0.65, 0.015, 1), [tx, 2.28, 1.76], [0.18, 0, 0]),
      transformed(createChamferedBox(1.48, 1.56, 0.08, 0.01, 1), [tx, 1.08, 1.56]),
    );
    // White refrigerated box truck cargo box + cab + aerodynamic roof fairing
    truckParts.push(
      transformed(createChamferedBox(1.26, 1.38, 2.15, 0.04, 1), [tx, 1.16, 2.68]),
      transformed(createChamferedBox(1.2, 1.12, 0.92, 0.05, 1), [tx, 1.02, 4.22]),
      transformed(createChamferedBox(1.12, 0.34, 0.68, 0.04, 1), [tx, 1.66, 4.02], [-0.24, 0, 0]),
    );
    // Windshield + grille + side mirrors + rear bumper + 4 wheels in dark slate
    whTrimParts.push(
      transformed(new THREE.BoxGeometry(1.06, 0.42, 0.06), [tx, 1.24, 4.68]),
      transformed(new THREE.BoxGeometry(0.85, 0.22, 0.06), [tx, 0.78, 4.68]),
      transformed(new THREE.BoxGeometry(0.1, 0.24, 0.08), [tx - 0.66, 1.18, 4.42]),
      transformed(new THREE.BoxGeometry(0.1, 0.24, 0.08), [tx + 0.66, 1.18, 4.42]),
      transformed(createChamferedBox(1.28, 0.12, 0.1, 0.01, 1), [tx, 0.48, 1.62]),
    );
    for (const wz of [2.12, 4.18]) {
      for (const wx of [tx - 0.56, tx + 0.56]) {
        whTrimParts.push(
          transformed(
            new THREE.CylinderGeometry(0.24, 0.24, 0.16, 14),
            [wx, 0.48, wz],
            [0, 0, Math.PI / 2],
          ),
        );
      }
    }
  }
  const warehouseTrim = mergeGeometries(whTrimParts);
  const loadingTrucks = mergeGeometries(truckParts);
  whTrimParts.forEach((p) => p.dispose());
  truckParts.forEach((p) => p.dispose());

  const coldStorageBeacon = mergeGeometries([
    transformed(new THREE.CylinderGeometry(0.14, 0.16, 0.2, 14), [0, 0.1, 0]),
    transformed(new THREE.SphereGeometry(0.14, 14, 10), [0, 0.2, 0]),
  ]);

  // Suggestion 1: Spinning fan rotors (Cold Storage rooftop condensers & Transformer radiators)
  const fanRotorCross = mergeGeometries([
    transformed(createChamferedBox(0.38, 0.025, 0.075, 0.005, 1), [0, 0, 0]),
    transformed(createChamferedBox(0.075, 0.025, 0.38, 0.005, 1), [0, 0, 0]),
    transformed(new THREE.CylinderGeometry(0.055, 0.055, 0.04, 10), [0, 0, 0]),
  ]);
  const xfmrFanRotorCross = mergeGeometries([
    transformed(createChamferedBox(0.30, 0.065, 0.024, 0.005, 1), [0, 0, 0]),
    transformed(createChamferedBox(0.065, 0.30, 0.024, 0.005, 1), [0, 0, 0]),
    transformed(new THREE.CylinderGeometry(0.045, 0.045, 0.036, 10), [0, 0, 0], [Math.PI / 2, 0, 0]),
  ]);

  // Suggestion 1: Generator exhaust smoke sphere puff
  const smokePuffGeo = new THREE.SphereGeometry(0.24, 10, 8);

  // Suggestion 4: Tank 2.4 m safety guardrail ring + pump river intake wake ring + EV stall power bar
  const tankMinRing = new THREE.TorusGeometry(1.90, 0.042, 10, 36);
  const intakeWakeRing = new THREE.RingGeometry(0.45, 0.58, 28);
  const evStallBarGeo = createChamferedBox(0.36, 0.07, 0.12, 0.015, 1);

  // Suggestion 2: Moving town traffic compact sedan + front headlights + rear taillights
  const trafficCarBody = mergeGeometries([
    transformed(createChamferedBox(0.86, 0.32, 1.72, 0.05, 1), [0, 0.28, 0]),
    transformed(createChamferedBox(0.76, 0.26, 0.92, 0.05, 1), [0, 0.54, -0.06]),
  ]);
  const trafficHeadlightBar = mergeGeometries([
    transformed(new THREE.BoxGeometry(0.18, 0.08, 0.05), [-0.26, 0.28, 0.87]),
    transformed(new THREE.BoxGeometry(0.18, 0.08, 0.05), [0.26, 0.28, 0.87]),
  ]);
  const trafficTaillightBar = mergeGeometries([
    transformed(new THREE.BoxGeometry(0.18, 0.08, 0.05), [-0.26, 0.28, -0.87]),
    transformed(new THREE.BoxGeometry(0.18, 0.08, 0.05), [0.26, 0.28, -0.87]),
  ]);
  const ambulanceBeaconBar = createChamferedBox(0.16, 0.10, 0.56, 0.02, 1);

  // 12 EV Charging Hub (12_ev_charging_hub.png) — 9.6 x 5.6 at [1.5, 0, 14.0]
  const evPad = createChamferedBox(9.6, 0.22, 5.6, 0.04, 2);
  const evCyanTrim = createCyanPadBorder(9.6, 5.6, 0.23, 0.22, 0.065);

  // V-pitched gull-wing canopy (centered over charger spine at z = -0.35)
  const evCanopy = mergeGeometries([
    transformed(createChamferedBox(9.3, 0.15, 2.35, 0.03, 1), [0, 2.74, -1.48], [0.13, 0, 0]),
    transformed(createChamferedBox(9.3, 0.15, 2.35, 0.03, 1), [0, 2.74, 0.78], [-0.13, 0, 0]),
    transformed(createChamferedBox(9.3, 0.18, 0.38, 0.02, 1), [0, 2.58, -0.35]),
  ]);

  const evGlowParts: THREE.BufferGeometry[] = [
    transformed(new THREE.BoxGeometry(9.32, 0.07, 0.07), [0, 2.89, -2.62]),
    transformed(new THREE.BoxGeometry(9.32, 0.07, 0.07), [0, 2.89, 1.92]),
    transformed(new THREE.BoxGeometry(0.07, 0.07, 4.54), [-4.66, 2.76, -0.35]),
    transformed(new THREE.BoxGeometry(0.07, 0.07, 4.54), [4.66, 2.76, -0.35]),
  ];
  for (const lx of [-3.0, -1.0, 1.0, 3.0]) {
    evGlowParts.push(
      transformed(new THREE.BoxGeometry(0.32, 0.04, 0.65), [lx, 2.66, -1.35], [0.13, 0, 0]),
      transformed(new THREE.BoxGeometry(0.32, 0.04, 0.65), [lx, 2.66, 0.65], [-0.13, 0, 0]),
    );
  }
  const evCanopyGlow = mergeGeometries(evGlowParts);
  evGlowParts.forEach((p) => p.dispose());

  // Central T-columns + Y-arms supporting gull-wing roof
  const colParts: THREE.BufferGeometry[] = [];
  for (const cx of [-2.6, 2.6]) {
    colParts.push(
      transformed(createChamferedBox(0.32, 2.38, 0.36, 0.025, 1), [cx, 1.4, -0.35]),
      transformed(createChamferedBox(0.46, 0.14, 0.5, 0.02, 1), [cx, 0.28, -0.35]),
      createStrut(new THREE.Vector3(cx, 2.35, -0.35), new THREE.Vector3(cx, 2.74, -1.55), 0.12, 6),
      createStrut(new THREE.Vector3(cx, 2.35, -0.35), new THREE.Vector3(cx, 2.74, 0.85), 0.12, 6),
    );
  }
  const evCanopyColumns = mergeGeometries(colParts);
  colParts.forEach((p) => p.dispose());

  // Glowing bay outline + charger HMI screen (driven per-instance by driveEvBays)
  const evBayGeo = mergeGeometries([
    transformed(createChamferedBox(1.16, 0.04, 0.09, 0.015, 1), [0, 0.18, -0.55]),
    transformed(createChamferedBox(1.16, 0.04, 0.09, 0.015, 1), [0, 0.18, 1.55]),
    transformed(createChamferedBox(0.09, 0.04, 2.1, 0.015, 1), [-0.54, 0.18, 0.5]),
    transformed(createChamferedBox(0.09, 0.04, 2.1, 0.015, 1), [0.54, 0.18, 0.5]),
    // Illuminated charger HMI screen on pedestal front
    transformed(createChamferedBox(0.24, 0.34, 0.05, 0.01, 1), [0, 1.05, -0.96]),
  ]);

  const evChargerPedestal = mergeGeometries([
    transformed(createChamferedBox(0.42, 1.42, 0.3, 0.03, 1), [0, 0.92, -1.12]),
    transformed(createChamferedBox(0.52, 0.14, 0.4, 0.02, 1), [0, 0.29, -1.12]),
    transformed(new THREE.TorusGeometry(0.16, 0.025, 8, 14, Math.PI * 1.1), [0.22, 0.82, -1.04]),
    transformed(new THREE.TubeGeometry(
      new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.22, 0.92, -1.02),
        new THREE.Vector3(0.34, 0.56, -0.78),
        new THREE.Vector3(0.24, 0.42, -0.45),
      ]), 10, 0.024, 6, false,
    )),
  ]);

  // Multi-colored aerodynamic parked EVs + dark-slate cabin glass, mirrors, headlights & wheels
  const carParts: THREE.BufferGeometry[] = [];
  const carTrimParts: THREE.BufferGeometry[] = [];
  const carSpecs: [number, string][] = [
    [-2.96, "#3B82F6"],
    [-1.48, "#DC2626"],
    [0.0, "#F8FAFC"],
    [2.96, "#64748B"],
  ];
  for (const [vx, hex] of carSpecs) {
    const body = mergeGeometries([
      transformed(createChamferedBox(0.96, 0.38, 1.88, 0.06, 2), [vx, 0.44, 0.65]),
      transformed(createChamferedBox(0.84, 0.32, 0.96, 0.07, 2), [vx, 0.74, 0.58]),
    ]);
    carParts.push(facetAndColor(body, hex, { colorVariance: 0.03, aoMinY: 0.25, aoMaxY: 0.9, aoStrength: 0.15 }));
    body.dispose();

    // Windshield, rear glass, side mirrors & 4 wheels
    carTrimParts.push(
      transformed(new THREE.BoxGeometry(0.76, 0.22, 0.88), [vx, 0.74, 0.58]),
      transformed(new THREE.BoxGeometry(0.1, 0.06, 0.06), [vx - 0.5, 0.64, 0.22]),
      transformed(new THREE.BoxGeometry(0.1, 0.06, 0.06), [vx + 0.5, 0.64, 0.22]),
    );
    for (const wz of [0.08, 1.22]) {
      for (const wx of [vx - 0.48, vx + 0.48]) {
        carTrimParts.push(
          transformed(new THREE.CylinderGeometry(0.17, 0.17, 0.12, 12), [wx, 0.36, wz], [0, 0, Math.PI / 2]),
        );
      }
    }
  }
  const evParkedCars = mergeColoredGeometries(carParts);
  const evCarTrim = mergeGeometries(carTrimParts);
  carParts.forEach((p) => p.dispose());
  carTrimParts.forEach((p) => p.dispose());

  // 13 Water Pump House (13_water_pump_house.png) — 4.8 x 4.4 at [-10.2, 0, 12.5]
  const weirParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(1.65, 0.72, 2.8, 0.03, 1), [-0.45, 0.04, 0]),
    transformed(createChamferedBox(1.85, 0.96, 0.24, 0.02, 1), [-0.45, 0.18, -1.32]),
    transformed(createChamferedBox(1.85, 0.96, 0.24, 0.02, 1), [-0.45, 0.18, 1.32]),
    transformed(createChamferedBox(0.24, 0.96, 2.8, 0.02, 1), [-1.25, 0.18, 0]),
  ];
  const intakeWeir = mergeGeometries(weirParts);
  weirParts.forEach((p) => p.dispose());

  const pumpPad = createChamferedBox(4.8, 0.22, 4.4, 0.04, 2);

  const phGableShape = new THREE.Shape();
  phGableShape.moveTo(-1.6, 0);
  phGableShape.lineTo(1.6, 0);
  phGableShape.lineTo(0, 0.78);
  phGableShape.closePath();
  const phGableGeo = new THREE.ExtrudeGeometry(phGableShape, { depth: 3.16, bevelEnabled: false });
  phGableGeo.center();

  const phBodyParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(3.2, 2.02, 3.2, 0.04, 1), [0, 1.23, -0.2]),
    transformed(phGableGeo, [0, 2.63, -0.2]),
    transformed(createChamferedBox(3.32, 0.22, 3.32, 0.02, 1), [0, 0.33, -0.2]),
    // Concrete pump skid + wall-mounted electrical control box & conduit
    transformed(createChamferedBox(1.65, 0.2, 0.68, 0.02, 1), [0, 0.32, 1.78]),
    transformed(createChamferedBox(0.46, 0.62, 0.2, 0.02, 1), [1.05, 1.28, 1.44]),
    transformed(new THREE.CylinderGeometry(0.03, 0.03, 0.8, 8), [1.05, 0.72, 1.44]),
    // Upper louvered vents on front & rear + personnel entrance door frame & concrete threshold
    transformed(createChamferedBox(0.75, 0.32, 0.08, 0.01, 1), [-0.65, 1.85, 1.42]),
    transformed(createChamferedBox(0.75, 0.32, 0.08, 0.01, 1), [0.65, 1.85, 1.42]),
    transformed(createChamferedBox(0.68, 1.25, 0.08, 0.015, 1), [-0.55, 0.88, 1.42]),
    transformed(createChamferedBox(0.86, 0.12, 0.42, 0.01, 1), [-0.55, 0.28, 1.6]),
  ];
  phGableGeo.dispose();
  const pumpHouseBody = mergeGeometries(phBodyParts);
  phBodyParts.forEach((p) => p.dispose());

  // 3 flanged blue intake suction pipes from river weir + rotary gate-valve handwheels + exterior centrifugal pump & ribbed electric motor
  const bluePipeParts: THREE.BufferGeometry[] = [];
  for (const pz of [-0.95, -0.2, 0.55]) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-2.65, -0.05, pz),
      new THREE.Vector3(-2.65, 0.85, pz),
      new THREE.Vector3(-1.62, 0.85, pz),
    ]);
    bluePipeParts.push(new THREE.TubeGeometry(curve, 16, 0.14, 12, false));
    // Pipe flanges & rotary gate-valve stems + handwheels
    bluePipeParts.push(
      transformed(new THREE.CylinderGeometry(0.21, 0.21, 0.08, 12), [-2.65, 0.42, pz]),
      transformed(new THREE.CylinderGeometry(0.21, 0.21, 0.08, 12), [-1.64, 0.85, pz], [0, 0, Math.PI / 2]),
      transformed(new THREE.CylinderGeometry(0.035, 0.035, 0.34, 8), [-2.12, 1.02, pz]),
      transformed(new THREE.TorusGeometry(0.14, 0.025, 8, 14), [-2.12, 1.2, pz], [Math.PI / 2, 0, 0]),
    );
  }
  // Exterior centrifugal pump volute, finned electric motor & suction/discharge header
  bluePipeParts.push(
    transformed(new THREE.CylinderGeometry(0.24, 0.24, 0.68, 14), [0.32, 0.66, 1.78], [0, 0, Math.PI / 2]),
    transformed(new THREE.CylinderGeometry(0.28, 0.28, 0.32, 14), [-0.34, 0.66, 1.78]),
    transformed(new THREE.CylinderGeometry(0.11, 0.11, 0.45, 10), [-0.34, 1.05, 1.56], [Math.PI / 3, 0, 0]),
    transformed(new THREE.CylinderGeometry(0.11, 0.11, 0.72, 10), [-0.72, 0.54, 1.78], [0, 0, Math.PI / 2]),
  );
  const pumpSuctionPipes = mergeGeometries(bluePipeParts);
  bluePipeParts.forEach((p) => p.dispose());

  // Standing-seam blue gabled metal roof
  const phRoofParts: THREE.BufferGeometry[] = [
    createGabledRoof(3.4, 0.82, 3.35, 0.22),
  ];
  for (let s = -1.35; s <= 1.35; s += 0.45) {
    phRoofParts.push(
      transformed(new THREE.BoxGeometry(1.92, 0.04, 0.05), [-0.94, 0.0, s], [0, 0, 0.42]),
      transformed(new THREE.BoxGeometry(1.92, 0.04, 0.05), [0.94, 0.0, s], [0, 0, -0.42]),
    );
  }
  const pumpHouseRoof = mergeGeometries(phRoofParts);
  phRoofParts.forEach((p) => p.dispose());

  const pumpGlow = mergeGeometries([
    transformed(new THREE.CylinderGeometry(0.11, 0.13, 0.24, 12), [0, 0.12, 0]),
    transformed(new THREE.SphereGeometry(0.11, 12, 10), [0, 0.24, 0]),
  ]);

  // 14 Elevated Tank and Conduits (14_elevated_tank_and_conduits.png) — 4.5 x 4.5 at [-6.3, 0, 14.0]
  const tankPad = createChamferedBox(4.5, 0.22, 4.5, 0.04, 2);
  const tankCyanTrim = createCyanPadBorder(4.5, 4.5, 0.23, 0.2, 0.065);

  const towerParts: THREE.BufferGeometry[] = [
    createLatticeTower(2.55, 2.15, 2.25, 2, 0.075),
    // Central vertical riser pipe + flanged elbow
    transformed(new THREE.CylinderGeometry(0.22, 0.24, 2.25, 16), [0, 1.22, 0]),
    transformed(new THREE.CylinderGeometry(0.28, 0.28, 0.08, 16), [0, 0.36, 0]),
    // Exterior vertical overflow/standpipe on right side
    transformed(new THREE.CylinderGeometry(0.09, 0.09, 2.35, 10), [1.95, 1.4, 0]),
    // Hemispherical steel tank bottom bowl
    transformed(
      new THREE.SphereGeometry(1.86, 24, 8, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5),
      [0, 2.35, 0],
      [0, 0, 0],
      [1, 0.42, 1],
    ),
    // Circumferential catwalk deck + 2-rail safety handrail
    transformed(new THREE.CylinderGeometry(2.12, 2.12, 0.1, 24), [0, 2.26, 0]),
    transformed(new THREE.TorusGeometry(2.08, 0.03, 8, 28), [0, 2.54, 0], [Math.PI / 2, 0, 0]),
    transformed(new THREE.TorusGeometry(2.08, 0.035, 8, 28), [0, 2.82, 0], [Math.PI / 2, 0, 0]),
    // Solid steel conical tank roof + central vent cap + aviation mast + ground riser isolation valve collar
    transformed(new THREE.ConeGeometry(1.96, 0.62, 24, 1), [0, 6.41, 0]),
    transformed(new THREE.CylinderGeometry(0.24, 0.26, 0.16, 12), [0, 6.72, 0]),
    transformed(new THREE.CylinderGeometry(0.025, 0.035, 0.72, 8), [0, 7.12, 0]),
    transformed(new THREE.CylinderGeometry(0.32, 0.32, 0.1, 16), [0, 0.92, 0]),
    // Vertical access ladder rails + safety cage hoops up tower & tank
    transformed(new THREE.CylinderGeometry(0.025, 0.025, 6.0, 8), [1.45, 3.2, 1.45]),
    transformed(new THREE.CylinderGeometry(0.025, 0.025, 6.0, 8), [1.72, 3.2, 1.25]),
  ];
  for (const cy of [2.6, 3.4, 4.2, 5.0, 5.8]) {
    towerParts.push(
      transformed(new THREE.TorusGeometry(0.24, 0.018, 6, 14), [1.62, cy, 1.38], [Math.PI / 2, 0, 0]),
    );
  }
  // 4 footing baseplates
  for (const [fx, fz] of [[-1.275, -1.275], [1.275, -1.275], [-1.275, 1.275], [1.275, 1.275]]) {
    towerParts.push(transformed(createChamferedBox(0.32, 0.1, 0.32, 0.015, 1), [fx, 0.25, fz]));
  }
  // 12 vertical handrail stanchions around catwalk
  for (let s = 0; s < 12; s++) {
    const a = (2 * Math.PI * s) / 12;
    towerParts.push(
      transformed(
        new THREE.CylinderGeometry(0.022, 0.022, 0.56, 6),
        [Math.cos(a) * 2.08, 2.54, Math.sin(a) * 2.08],
      ),
    );
  }
  for (let ly = 0.5; ly <= 6.0; ly += 0.42) {
    towerParts.push(
      createStrut(
        new THREE.Vector3(1.45, ly, 1.45),
        new THREE.Vector3(1.72, ly, 1.25),
        0.018,
        6,
      ),
    );
  }
  const tankLatticeLegs = mergeGeometries(towerParts);
  towerParts.forEach((p) => p.dispose());

  // Translucent cylindrical glass tank wall
  const tankShell = new THREE.CylinderGeometry(1.85, 1.85, 3.8, 24, 2);

  const tankWaterFill = new THREE.CylinderGeometry(1.74, 1.74, 3.8, 32, 4);

  // Hospital emergency ambulance (body, dark wheels/cab glass trim, red stripe & beacon)
  const ambParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(1.9, 0.68, 1.05, 0.05, 1), [0, 0.58, 0]),
    transformed(createChamferedBox(0.75, 0.54, 0.96, 0.05, 1), [1.18, 0.50, 0]),
    transformed(createChamferedBox(0.24, 0.10, 0.72, 0.02, 1), [1.02, 0.80, 0]),
  ];
  const hospitalAmbulance = mergeGeometries(ambParts);
  ambParts.forEach((p) => p.dispose());

  const ambTrimParts: THREE.BufferGeometry[] = [
    transformed(new THREE.CylinderGeometry(0.20, 0.20, 0.14, 12), [-0.52, 0.20, 0.50], [Math.PI / 2, 0, 0]),
    transformed(new THREE.CylinderGeometry(0.20, 0.20, 0.14, 12), [-0.52, 0.20, -0.50], [Math.PI / 2, 0, 0]),
    transformed(new THREE.CylinderGeometry(0.20, 0.20, 0.14, 12), [1.12, 0.20, 0.48], [Math.PI / 2, 0, 0]),
    transformed(new THREE.CylinderGeometry(0.20, 0.20, 0.14, 12), [1.12, 0.20, -0.48], [Math.PI / 2, 0, 0]),
    transformed(new THREE.BoxGeometry(0.06, 0.28, 0.78), [1.54, 0.58, 0]),
    transformed(new THREE.BoxGeometry(0.42, 0.24, 0.06), [1.18, 0.58, 0.46]),
    transformed(new THREE.BoxGeometry(0.42, 0.24, 0.06), [1.18, 0.58, -0.46]),
    transformed(createChamferedBox(0.08, 0.14, 1.06, 0.02, 1), [-0.94, 0.24, 0]),
    transformed(createChamferedBox(0.08, 0.14, 0.98, 0.02, 1), [1.54, 0.24, 0]),
  ];
  const hospitalAmbulanceTrim = mergeGeometries(ambTrimParts);
  ambTrimParts.forEach((p) => p.dispose());

  const ambRedParts: THREE.BufferGeometry[] = [
    transformed(new THREE.BoxGeometry(1.72, 0.13, 0.03), [0, 0.56, 0.525]),
    transformed(new THREE.BoxGeometry(1.72, 0.13, 0.03), [0, 0.56, -0.525]),
    transformed(createChamferedBox(0.18, 0.12, 0.28, 0.02, 1), [1.02, 0.87, 0.18]),
    transformed(createChamferedBox(0.18, 0.12, 0.28, 0.02, 1), [1.02, 0.87, -0.18]),
  ];
  const hospitalAmbulanceRed = mergeGeometries(ambRedParts);
  ambRedParts.forEach((p) => p.dispose());

  // School courtyard sports court + court markings
  const schoolSportsCourt = createChamferedBox(6.8, 0.08, 4.0, 0.02, 1);
  const sLineParts: THREE.BufferGeometry[] = [
    transformed(new THREE.PlaneGeometry(6.2, 0.1), [0, 0.05, -1.75], [-Math.PI / 2, 0, 0]),
    transformed(new THREE.PlaneGeometry(6.2, 0.1), [0, 0.05, 1.75], [-Math.PI / 2, 0, 0]),
    transformed(new THREE.PlaneGeometry(0.1, 3.6), [-3.05, 0.05, 0], [-Math.PI / 2, 0, 0]),
    transformed(new THREE.PlaneGeometry(0.1, 3.6), [3.05, 0.05, 0], [-Math.PI / 2, 0, 0]),
    transformed(new THREE.PlaneGeometry(0.1, 3.5), [0, 0.05, 0], [-Math.PI / 2, 0, 0]),
    transformed(new THREE.RingGeometry(0.55, 0.65, 24), [0, 0.05, 0], [-Math.PI / 2, 0, 0]),
    // Twin basketball court backboards, poles & rims at left & right court ends
    transformed(new THREE.CylinderGeometry(0.04, 0.04, 1.45, 8), [-3.22, 0.72, 0]),
    transformed(new THREE.CylinderGeometry(0.04, 0.04, 1.45, 8), [3.22, 0.72, 0]),
    transformed(createChamferedBox(0.06, 0.42, 0.68, 0.01, 1), [-3.05, 1.42, 0]),
    transformed(createChamferedBox(0.06, 0.42, 0.68, 0.01, 1), [3.05, 1.42, 0]),
    transformed(new THREE.TorusGeometry(0.13, 0.02, 6, 14), [-2.9, 1.28, 0], [Math.PI / 2, 0, 0]),
    transformed(new THREE.TorusGeometry(0.13, 0.02, 6, 14), [2.9, 1.28, 0], [Math.PI / 2, 0, 0]),
  ];
  const schoolSportsLines = mergeGeometries(sLineParts);
  sLineParts.forEach((p) => p.dispose());

  // Underground copper-amber trunk feeder conduits linking generation -> substation -> hubs
  const powerCurveMain = createRoundedConduitPath(
    [
      [ASSET_POS.utilityTie[0], 0.12, ASSET_POS.utilityTie[2]],
      [ASSET_POS.substation[0] - 2.4, 0.12, ASSET_POS.substation[2] - 6.0],
      [ASSET_POS.substation[0], 0.12, ASSET_POS.substation[2]],
      [ROADS.westX + 1.8, 0.12, ROADS.midZ - 4.2],
      [ROADS.westX + 1.8, 0.12, 4.2],
      [ASSET_POS.hospital[0] - 3.2, 0.12, ASSET_POS.hospital[2]],
      [ASSET_POS.evHub[0], 0.12, ROADS.southZ - 3.0],
      [ASSET_POS.evHub[0], 0.12, ASSET_POS.evHub[2]],
    ],
    0.85,
  );
  const powerCurveBess = createRoundedConduitPath(
    [
      [ASSET_POS.substation[0], 0.12, ASSET_POS.substation[2]],
      [ROADS.westX + 1.2, 0.12, ROADS.northZ + 2.2],
      [ASSET_POS.solar[0], 0.12, ROADS.northZ - 4.2],
      [ASSET_POS.bess[0] - 3.0, 0.12, ROADS.northZ - 4.0],
      [ASSET_POS.bess[0], 0.12, ASSET_POS.bess[2]],
    ],
    0.85,
  );
  const powerCurveEast = createRoundedConduitPath(
    [
      [ASSET_POS.substation[0] + 2.8, 3.08, ASSET_POS.substation[2] + 1.2],
      [ASSET_POS.homes[0] - 4.8, 3.08, ROADS.northZ + 2.4],
      [ASSET_POS.homes[0] + 5.2, 3.08, ROADS.northZ + 2.4],
      [ASSET_POS.coldStorage[0] - 4.2, 3.08, ASSET_POS.coldStorage[2] - 2.8],
    ],
    0.45,
  );
  const powerCurveCivic = createRoundedConduitPath(
    [
      [ASSET_POS.hospital[0] - 3.4, 2.98, 5.2],
      [ASSET_POS.generator[0] - 0.5, 2.98, 5.2],
      [ROADS.eastX + 2.0, 2.98, 5.2],
      [ASSET_POS.school[0] - 4.2, 2.98, ASSET_POS.school[2] - 3.0],
    ],
    0.45,
  );
  const powerCurvePark = createRoundedConduitPath(
    [
      [ROADS.westX + 2.2, 2.98, ROADS.southZ - 3.5],
      [BRIDGE_SPAN_X[1] + 1.5, 3.18, ROADS.southZ - 2.4],
      [BRIDGE_SPAN_X[0] - 1.5, 3.18, ROADS.southZ - 2.4],
      [EXPANSION_PLOTS[1].center[0] + 2.8, 2.88, ROADS.southZ - 2.6],
      [EXPANSION_PLOTS[1].center[0] + 1.8, 2.88, EXPANSION_PLOTS[1].center[2] + 3.2],
    ],
    0.45,
  );
  const powerTubes = mergeGeometries([
    new THREE.TubeGeometry(powerCurveMain, 120, 0.11, 10, false),
    new THREE.TubeGeometry(powerCurveBess, 90, 0.1, 10, false),
  ]);

  // Overhead distribution poles + porcelain insulators + sagged 3-phase catenary wires covering ALL districts
  const poleParts: THREE.BufferGeometry[] = [];
  const poleInsParts: THREE.BufferGeometry[] = [];
  const catParts: THREE.BufferGeometry[] = [];
  const poleIns = createPorcelainBushing(0.28, 0.055, 3);

  const overheadSpans: [number, number, number][][] = [
    // 1. Utility Tie -> Substation
    [
      [ASSET_POS.utilityTie[0], 3.1, ASSET_POS.utilityTie[2] + 2.2],
      [(ASSET_POS.utilityTie[0] + ASSET_POS.substation[0]) / 2, 3.1, ROADS.northZ - 2.0],
      [ASSET_POS.substation[0], 3.1, ASSET_POS.substation[2] - 3.0],
    ],
    // 2. Substation -> Solar -> BESS -> NE-02 Telemetry Control Center
    [
      [ASSET_POS.substation[0] + 2.8, 3.0, ASSET_POS.substation[2] - 3.0],
      [ROADS.westX + 1.5, 3.1, ROADS.northZ + 2.2],
      [ASSET_POS.solar[0], 3.1, ROADS.northZ - 3.5],
      [ASSET_POS.bess[0], 3.0, ASSET_POS.bess[2] + 2.6],
      [EXPANSION_PLOTS[0].center[0] - 1.4, 2.9, ROADS.northZ - 2.4],
    ],
    // 3. Substation -> Residential Homes -> Cold Storage
    [
      [ASSET_POS.substation[0] + 2.8, 3.0, ASSET_POS.substation[2] + 1.2],
      [ASSET_POS.homes[0] - 4.8, 3.0, ROADS.northZ + 2.4],
      [ASSET_POS.homes[0] + 5.2, 3.0, ROADS.northZ + 2.4],
      [ASSET_POS.coldStorage[0] - 4.2, 3.0, ASSET_POS.coldStorage[2] - 2.8],
    ],
    // 4. Substation -> West Spine -> EV Hub -> SE-03 Hydroponic Greenhouse
    [
      [ASSET_POS.substation[0] + 2.8, 2.9, ASSET_POS.substation[2] + 2.6],
      [ROADS.westX + 2.2, 3.0, ROADS.midZ - 2.2],
      [ROADS.westX + 2.2, 3.0, 6.0],
      [ROADS.westX + 2.2, 2.9, ROADS.southZ - 3.5],
      [ASSET_POS.evHub[0] - 2.0, 3.0, ROADS.southZ - 2.6],
      [ASSET_POS.evHub[0], 2.9, ASSET_POS.evHub[2] - 3.2],
      [ROADS.eastX + 2.0, 2.9, ROADS.southZ + 2.4],
      [EXPANSION_PLOTS[2].center[0] - 3.2, 2.9, EXPANSION_PLOTS[2].center[2] - 2.8],
    ],
    // 5. West Spine -> Hospital -> Backup Generator -> East Spine -> School
    [
      [ROADS.westX + 2.2, 3.0, 6.0],
      [ASSET_POS.hospital[0] - 3.4, 2.9, 5.2],
      [ASSET_POS.generator[0] - 0.5, 2.9, 5.2],
      [ROADS.eastX + 2.0, 2.9, 5.2],
      [ASSET_POS.school[0] - 4.2, 2.9, ASSET_POS.school[2] - 3.0],
    ],
    // 6. West Spine -> River Bridge Poles -> W-04 Community Gazebo & Park Pond
    [
      [ROADS.westX + 2.2, 2.9, ROADS.southZ - 3.5],
      [BRIDGE_SPAN_X[1] + 1.5, 3.1, ROADS.southZ - 2.4],
      [BRIDGE_SPAN_X[0] - 1.5, 3.1, ROADS.southZ - 2.4],
      [EXPANSION_PLOTS[1].center[0] + 2.8, 2.8, ROADS.southZ - 2.6],
      [EXPANSION_PLOTS[1].center[0] + 1.8, 2.8, EXPANSION_PLOTS[1].center[2] + 3.2],
    ],
  ];

  const poleSeen = new Set<string>();
  const addPole = (px: number, topY: number, pz: number) => {
    const key = `${px.toFixed(1)},${pz.toFixed(1)}`;
    if (poleSeen.has(key)) return;
    poleSeen.add(key);
    poleParts.push(
      transformed(new THREE.CylinderGeometry(0.08, 0.11, topY, 8), [px, topY / 2, pz]),
      transformed(createChamferedBox(1.3, 0.1, 0.1, 0.015, 1), [px, topY - 0.12, pz]),
      createStrut(new THREE.Vector3(px, topY - 0.6, pz), new THREE.Vector3(px - 0.45, topY - 0.12, pz), 0.025, 6),
      createStrut(new THREE.Vector3(px, topY - 0.6, pz), new THREE.Vector3(px + 0.45, topY - 0.12, pz), 0.025, 6),
    );
    for (const dx of [-0.52, 0, 0.52]) {
      poleInsParts.push(transformed(poleIns, [px + dx, topY - 0.06, pz]));
    }
  };

  for (const span of overheadSpans) {
    for (const [px, py, pz] of span) {
      addPole(px, py, pz);
    }
    for (let i = 0; i < span.length - 1; i++) {
      const a = span[i];
      const b = span[i + 1];
      for (const dx of [-0.52, 0, 0.52]) {
        const p0 = new THREE.Vector3(a[0] + dx, a[1] + 0.18, a[2]);
        const p2 = new THREE.Vector3(b[0] + dx, b[1] + 0.18, b[2]);
        const mid = p0.clone().lerp(p2, 0.5);
        mid.y -= 0.42; // realistic catenary sag
        const curve = new THREE.CatmullRomCurve3([p0, mid, p2]);
        catParts.push(new THREE.TubeGeometry(curve, 16, 0.024, 6, false));
      }
    }
  }
  poleIns.dispose();
  const powerPoles = mergeGeometries(poleParts);
  const powerPoleInsulators = mergeGeometries(poleInsParts);
  const powerCatenary = mergeGeometries(catParts);
  poleParts.forEach((p) => p.dispose());
  poleInsParts.forEach((p) => p.dispose());
  catParts.forEach((p) => p.dispose());

      // ------------------------------------------------------------------
  // 3 Populated Expansion Districts (replacing bare reservation pads)
  // ------------------------------------------------------------------
  const expPlot0 = EXPANSION_PLOTS[0]; // NE Operations Extension: Telemetry & Grid Control Annex
  const expPlot1 = EXPANSION_PLOTS[1]; // West Park Extension: Timber Gazebo + Eco-Pond
  const expPlot2 = EXPANSION_PLOTS[2]; // SE Civic Extension: Hydroponic Glasshouse Conservatory

  const [e0x, , e0z] = expPlot0.center;
  const [e0w, e0d] = expPlot0.size;
  const [e1x, , e1z] = expPlot1.center;
  const [e1w, e1d] = expPlot1.size;
  const [e2x, , e2z] = expPlot2.center;
  const [e2w, e2d] = expPlot2.size;

  // Expansion Pads + Connecting Approaches (concrete aprons + stone park terraces)
  const expPadParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(e0w, 0.16, e0d, 0.04, 1), [e0x, 0.08, e0z]),
    transformed(createChamferedBox(e1w, 0.14, e1d, 0.04, 1), [e1x, 0.07, e1z]),
    // Stepping-stone apron linking West Park gazebo terrace cleanly to river promenade
    transformed(createChamferedBox(1.8, 0.06, 1.5, 0.02, 1), [e1x + e1w / 2 + 0.35, 0.03, e1z]),
    transformed(createChamferedBox(e2w, 0.16, e2d, 0.04, 1), [e2x, 0.08, e2z]),
  ];
  const expansionPads = mergeGeometries(expPadParts);
  expPadParts.forEach((p) => p.dispose());

  // --- Item 1 (NE-02): Grid Operations & Telemetry Control Center + HVAC + Comms Tower ---
  const cHx = e0x - 0.85;
  const cHz = e0z + 0.1;
  const tCx = e0x + 2.45;
  const tCz = e0z - 0.55;
  const ctrlWhiteParts: THREE.BufferGeometry[] = [
    // Main telemetry operations building
    transformed(createChamferedBox(4.3, 1.85, 3.15, 0.05, 1), [cHx, 1.08, cHz]),
    // Raised entrance vestibule wing
    transformed(createChamferedBox(1.5, 1.35, 1.1, 0.04, 1), [cHx - 1.2, 0.82, cHz + 1.82]),
    // Utility communications cabinet beside tower
    transformed(createChamferedBox(1.35, 1.05, 1.25, 0.04, 1), [tCx - 0.15, 0.68, e0z + 1.35]),
  ];
  const ctrlSteelParts: THREE.BufferGeometry[] = [
    // Roof overhang & fascia parapet
    transformed(createChamferedBox(4.65, 0.22, 3.45, 0.03, 1), [cHx, 2.08, cHz]),
    // Twin rooftop HVAC condenser shrouds
    transformed(createChamferedBox(1.05, 0.42, 0.95, 0.02, 1), [cHx - 1.1, 2.38, cHz]),
    transformed(createChamferedBox(1.05, 0.42, 0.95, 0.02, 1), [cHx + 0.85, 2.38, cHz]),
    // Communications mast footing + tapered steel lattice legs + cross-arms + parabolic telemetry dish
    transformed(createChamferedBox(1.3, 0.2, 1.3, 0.03, 1), [tCx, 0.25, tCz]),
    createStrut(new THREE.Vector3(tCx - 0.42, 0.35, tCz - 0.42), new THREE.Vector3(tCx - 0.12, 4.15, tCz - 0.12), 0.045, 6),
    createStrut(new THREE.Vector3(tCx + 0.42, 0.35, tCz - 0.42), new THREE.Vector3(tCx + 0.12, 4.15, tCz - 0.12), 0.045, 6),
    createStrut(new THREE.Vector3(tCx - 0.42, 0.35, tCz + 0.42), new THREE.Vector3(tCx - 0.12, 4.15, tCz + 0.12), 0.045, 6),
    createStrut(new THREE.Vector3(tCx + 0.42, 0.35, tCz + 0.42), new THREE.Vector3(tCx + 0.12, 4.15, tCz + 0.12), 0.045, 6),
    transformed(new THREE.CylinderGeometry(0.05, 0.07, 1.1, 8), [tCx, 4.55, tCz]),
    transformed(new THREE.CylinderGeometry(0.55, 0.14, 0.28, 12), [tCx - 0.25, 3.65, tCz], [0, 0, Math.PI / 3]),
  ];
  for (const h of [1.25, 2.35, 3.35]) {
    const hw = 0.42 - (h / 4.2) * 0.28;
    ctrlSteelParts.push(
      transformed(createChamferedBox(hw * 2, 0.07, 0.07, 0.01, 1), [tCx, h, tCz - hw]),
      transformed(createChamferedBox(hw * 2, 0.07, 0.07, 0.01, 1), [tCx, h, tCz + hw]),
      transformed(createChamferedBox(0.07, 0.07, hw * 2, 0.01, 1), [tCx - hw, h, tCz]),
      transformed(createChamferedBox(0.07, 0.07, hw * 2, 0.01, 1), [tCx + hw, h, tCz]),
    );
  }
  // Matte dark fiber/telemetry duct connecting Control Annex -> BESS yard
  const ctrlTrenchCurve = createRoundedConduitPath(
    [
      [tCx - 0.15, 0.08, e0z + 1.35],
      [e0x - 2.4, 0.08, e0z],
      [expPlot0.stubTarget[0], 0.08, expPlot0.stubTarget[2]],
    ],
    0.55,
  );
  ctrlSteelParts.push(new THREE.TubeGeometry(ctrlTrenchCurve, 24, 0.085, 8, false));

  const ctrlWinParts: THREE.BufferGeometry[] = [
    // Illuminated control-room panoramic windows (front & side) + tower telemetry beacon
    transformed(new THREE.BoxGeometry(2.3, 0.65, 0.08), [cHx + 0.75, 1.28, cHz + 1.59]),
    transformed(new THREE.BoxGeometry(2.6, 0.65, 0.08), [cHx, 1.28, cHz - 1.59]),
    transformed(new THREE.BoxGeometry(0.08, 0.65, 1.8), [cHx - 2.16, 1.28, cHz]),
    transformed(new THREE.SphereGeometry(0.14, 8, 8), [tCx, 5.12, tCz]),
  ];
  const ctrlHvacPositions: [number, number, number][] = [
    [cHx - 1.1, 2.61, cHz],
    [cHx + 0.85, 2.61, cHz],
  ];
  const expCtrlSteel = mergeGeometries(ctrlSteelParts);
  const expCtrlWhite = mergeGeometries(ctrlWhiteParts);
  const expCtrlWindows = mergeGeometries(ctrlWinParts);
  ctrlSteelParts.forEach((p) => p.dispose());
  ctrlWhiteParts.forEach((p) => p.dispose());
  ctrlWinParts.forEach((p) => p.dispose());

  // --- Item 2 (W-04): Riverside Community Gazebo, Eco-Pond & Picnic Plaza ---
  const gCx = e1x - 1.35;
  const gCz = e1z - 0.35;
  const pCx = e1x + 1.6;
  const pCz = e1z + 0.1;
  const parkWoodParts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 6; i++) {
    const ang = (i * Math.PI) / 3;
    const px = gCx + Math.cos(ang) * 1.42;
    const pz = gCz + Math.sin(ang) * 1.42;
    parkWoodParts.push(transformed(new THREE.CylinderGeometry(0.085, 0.1, 1.95, 8), [px, 1.24, pz]));
  }
  // Wooden perimeter bench seat inside gazebo + 2 park picnic tables near pond
  parkWoodParts.push(
    transformed(new THREE.CylinderGeometry(1.5, 1.5, 0.14, 6), [gCx, 2.24, gCz]),
    transformed(createChamferedBox(1.15, 0.1, 0.62, 0.02, 1), [pCx, 0.62, e1z - 2.15]),
    transformed(createChamferedBox(1.15, 0.08, 0.24, 0.01, 1), [pCx, 0.4, e1z - 2.55]),
    transformed(createChamferedBox(1.15, 0.08, 0.24, 0.01, 1), [pCx, 0.4, e1z - 1.75]),
  );
  const parkStoneParts: THREE.BufferGeometry[] = [
    // Gazebo octagonal dais
    transformed(new THREE.CylinderGeometry(1.75, 1.9, 0.22, 8), [gCx, 0.24, gCz]),
    // Rectangular pond stone coping walls around sunken water surface
    transformed(createChamferedBox(2.2, 0.24, 0.26, 0.02, 1), [pCx, 0.24, pCz - 1.5]),
    transformed(createChamferedBox(2.2, 0.24, 0.26, 0.02, 1), [pCx, 0.24, pCz + 1.5]),
    transformed(createChamferedBox(0.26, 0.24, 3.2, 0.02, 1), [pCx - 0.97, 0.24, pCz]),
    transformed(createChamferedBox(0.26, 0.24, 3.2, 0.02, 1), [pCx + 0.97, 0.24, pCz]),
    // Pond bed slab
    transformed(new THREE.BoxGeometry(1.72, 0.08, 2.8), [pCx, 0.14, pCz]),
  ];
  const parkRoofParts: THREE.BufferGeometry[] = [
    transformed(new THREE.ConeGeometry(2.22, 1.18, 6), [gCx, 2.86, gCz]),
    transformed(new THREE.SphereGeometry(0.16, 10, 8), [gCx, 3.48, gCz]),
  ];
  const parkFoliageParts: THREE.BufferGeometry[] = [];
  for (const [sx, sz, r] of [
    [e1x - 2.85, e1z + 2.25, 0.42],
    [e1x + 2.85, e1z + 2.25, 0.4],
    [e1x - 2.85, e1z - 2.35, 0.38],
    [e1x + 0.2, e1z + 2.15, 0.34],
  ] as [number, number, number][]) {
    parkFoliageParts.push(
      facetAndColor(
        transformed(new THREE.DodecahedronGeometry(r, 0), [sx, 0.14 + r * 0.72, sz]),
        "#5B8B46",
        { jitter: [0.04, 0.04, 0.04], colorVariance: 0.08 },
      ),
    );
  }
  const parkPondWater = transformed(
    new THREE.PlaneGeometry(1.68, 2.74),
    [pCx, 0.26, pCz],
    [-Math.PI / 2, 0, 0],
  );
  const parkLantern = transformed(new THREE.SphereGeometry(0.18, 10, 8), [gCx, 1.98, gCz]);

  // --- Item 3 (SE-03): Solar Hydroponic Greenhouse & Vertical Farm Conservatory ---
  const ghCx = e2x - 1.05;
  const ghCz = e2z + 0.15;
  const ghSteelParts: THREE.BufferGeometry[] = [
    // Masonry kneewall plinth
    transformed(createChamferedBox(5.3, 0.44, 3.85, 0.03, 1), [ghCx, 0.36, ghCz]),
    // Ridge beam + gable end steel mullions
    transformed(createChamferedBox(5.25, 0.12, 0.12, 0.01, 1), [ghCx, 2.68, ghCz]),
  ];
  for (let i = 0; i <= 4; i++) {
    const rx = ghCx - 2.45 + i * 1.225;
    ghSteelParts.push(
      transformed(createChamferedBox(0.09, 1.55, 0.09, 0.01, 1), [rx, 1.28, ghCz - 1.82]),
      transformed(createChamferedBox(0.09, 1.55, 0.09, 0.01, 1), [rx, 1.28, ghCz + 1.82]),
      createStrut(new THREE.Vector3(rx, 2.02, ghCz - 1.82), new THREE.Vector3(rx, 2.68, ghCz), 0.04, 6),
      createStrut(new THREE.Vector3(rx, 2.02, ghCz + 1.82), new THREE.Vector3(rx, 2.68, ghCz), 0.04, 6),
    );
  }
  const ghGlassParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(5.0, 1.55, 3.65, 0.04, 1), [ghCx, 1.3, ghCz]),
    // Pitched greenhouse skylight roof prism (rotated chamfered wedge via two sloped glass panes)
    transformed(new THREE.BoxGeometry(5.02, 0.08, 1.98), [ghCx, 2.36, ghCz - 0.92], [0.34, 0, 0]),
    transformed(new THREE.BoxGeometry(5.02, 0.08, 1.98), [ghCx, 2.36, ghCz + 0.92], [-0.34, 0, 0]),
  ];
  const ghSiloParts: THREE.BufferGeometry[] = [
    transformed(new THREE.CylinderGeometry(0.62, 0.66, 2.35, 12), [e2x + 2.85, 1.32, e2z - 1.25]),
    transformed(new THREE.CylinderGeometry(0.62, 0.66, 2.35, 12), [e2x + 2.85, 1.32, e2z + 0.2]),
    transformed(new THREE.SphereGeometry(0.62, 12, 8), [e2x + 2.85, 2.48, e2z - 1.25]),
    transformed(new THREE.SphereGeometry(0.62, 12, 8), [e2x + 2.85, 2.48, e2z + 0.2]),
    transformed(createChamferedBox(1.55, 0.88, 1.3, 0.03, 1), [e2x + 2.85, 0.62, e2z + 1.55]),
  ];
  const ghCropParts: THREE.BufferGeometry[] = [];
  for (const rz of [-1.05, 0, 1.05]) {
    ghCropParts.push(
      facetAndColor(
        transformed(createChamferedBox(4.1, 0.42, 0.56, 0.05, 1), [ghCx, 0.82, ghCz + rz]),
        "#3DA35D",
        { jitter: [0.03, 0.05, 0.03], colorVariance: 0.1 },
      ),
    );
  }
  const ghGlowParts: THREE.BufferGeometry[] = [
    transformed(new THREE.BoxGeometry(4.2, 0.08, 0.18), [ghCx, 1.88, ghCz - 0.75]),
    transformed(new THREE.BoxGeometry(4.2, 0.08, 0.18), [ghCx, 1.88, ghCz + 0.75]),
  ];
  const ghShedRoof = transformed(
    createChamferedBox(1.75, 0.14, 1.5, 0.02, 1),
    [e2x + 2.85, 1.12, e2z + 1.55],
    [0.14, 0, 0],
  );

  // Merge grouped geometries cleanly for Expansion Plots
  const expParkWood = mergeGeometries(parkWoodParts);
  const expParkStone = mergeGeometries(parkStoneParts);
  const expParkRoof = mergeGeometries(parkRoofParts);
  const expParkFoliage = mergeColoredGeometries(parkFoliageParts);
  const expGreenhouseSteel = mergeGeometries(ghSteelParts);
  const expGreenhouseGlass = mergeGeometries(ghGlassParts);
  const expGreenhouseSilos = mergeGeometries(ghSiloParts);
  const expGreenhouseCrops = mergeColoredGeometries(ghCropParts);
  const expGreenhouseLights = mergeGeometries(ghGlowParts);
  parkWoodParts.forEach((p) => p.dispose());
  parkStoneParts.forEach((p) => p.dispose());
  parkRoofParts.forEach((p) => p.dispose());
  parkFoliageParts.forEach((p) => p.dispose());
  ghSteelParts.forEach((p) => p.dispose());
  ghGlassParts.forEach((p) => p.dispose());
  ghSiloParts.forEach((p) => p.dispose());
  ghCropParts.forEach((p) => p.dispose());
  ghGlowParts.forEach((p) => p.dispose());

  return {
    expansionPads,
    expCtrlSteel,
    expCtrlWhite,
    expCtrlWindows,
    ctrlHvacPositions,
    expParkWood,
    expParkStone,
    expParkRoof,
    expParkFoliage,
    parkPondWater,
    parkLantern,
    expGreenhouseSteel,
    expGreenhouseGlass,
    expGreenhouseSilos,
    expGreenhouseCrops,
    expGreenhouseLights,
    ghShedRoof,
    terrainTop,
    terrainTopsoil,
    terrainBedrock,
    riverBed,
    riverBanks,
    riverBridge,
    roadSurface,
    roadCurbs,
    roadStreetlights,
    roadStreetlightPools,
    roadMarkings,
    terrainTreeTrunks,
    terrainTrees,
    substationPad,
    substationCyanTrim,
    perimeterFence,
    perimeterFenceMesh,
    gantryBusbars,
    substationInsulators,
    substationClampGlow,
    transformerBody,
    transformerBushings,
    radiatorFins,
    windingGlow,
    warningRing,
    utilityPad,
    utilityCyanTrim,
    transmissionPylons,
    utilityInsulators,
    utilityBreaker,
    solarPad,
    solarCyanTrim,
    solarFrames,
    pvPanels,
    solarCombinerGlow,
    bessPad,
    bessCyanTrim,
    bessContainer,
    bessVents,
    bessDoorLed,
    bessSocBar,
    bessSocHousing,
    hospitalPad,
    hospitalCyanTrim,
    hospitalBuilding,
    hospitalWindows,
    hospitalCross,
    hospitalEntrance,
    hospitalLandscape,
    hospitalHelipadLights,
    hospitalAmbulance,
    hospitalAmbulanceTrim,
    hospitalAmbulanceRed,
    helipadPad,
    telecomTower,
    generatorPad,
    generatorCyanTrim,
    generatorHousing,
    generatorSkid,
    generatorBeacon,
    homesPad,
    homesCyanTrim,
    homesLawn,
    homesYardFences,
    homesYardTrees,
    houseBody,
    houseRoof,
    schoolPad,
    schoolCyanTrim,
    schoolBuilding,
    schoolTrim,
    schoolWindows,
    schoolTrees,
    schoolClock,
    schoolSportsCourt,
    schoolSportsLines,
    coldStoragePad,
    coldStorageCyanTrim,
    warehouseBody,
    warehouseRoof,
    warehouseTrim,
    warehouseWindows,
    loadingTrucks,
    coldStorageBeacon,
    evPad,
    evCyanTrim,
    evCanopy,
    evCanopyGlow,
    evCanopyColumns,
    evBayGeo,
    evChargerPedestal,
    evParkedCars,
    evCarTrim,
    intakeWeir,
    pumpPad,
    pumpHouseBody,
    pumpSuctionPipes,
    pumpHouseRoof,
    pumpGlow,
    tankPad,
    tankCyanTrim,
    tankLatticeLegs,
    tankShell,
    tankWaterFill,
    tankMinRing,
    intakeWakeRing,
    evStallBarGeo,
    fanRotorCross,
    xfmrFanRotorCross,
    smokePuffGeo,
    trafficCarBody,
    trafficHeadlightBar,
    trafficTaillightBar,
    ambulanceBeaconBar,
    powerTubes,
    powerPoles,
    powerPoleInsulators,
    powerCatenary,
    powerCurves: [
      powerCurveMain,
      powerCurveBess,
      powerCurveEast,
      powerCurveCivic,
      powerCurvePark,
    ],
  };
})();

// ----------------------------------------------------------------------
// Material class factory (style_bible.material_rules.classes)
// ----------------------------------------------------------------------
type MaterialOpts = THREE.MeshStandardMaterialParameters &
  THREE.MeshPhysicalMaterialParameters;

function materialFor(
  className: string,
  albedo: string,
  opts: MaterialOpts = {},
): THREE.Material {
  const color = new THREE.Color(albedo);
  const base: MaterialOpts = {
    color,
    flatShading: true,
    ...opts,
  };

  switch (className) {
    case "terrain_matte":
      return new THREE.MeshStandardMaterial({
        ...base,
        roughness: 0.9,
        metalness: 0.02,
      });
    case "cutaway_earth":
      return new THREE.MeshStandardMaterial({
        ...base,
        roughness: 0.95,
        metalness: 0.0,
      });
    case "asphalt":
      return new THREE.MeshStandardMaterial({
        ...base,
        roughness: 0.88,
        metalness: 0.04,
      });
    case "concrete":
      return new THREE.MeshStandardMaterial({
        ...base,
        map: opts.map ?? TEX.concrete,
        bumpMap: opts.bumpMap ?? TEX.concrete,
        bumpScale: 0.015,
        roughness: 0.85,
        metalness: 0.05,
      });
    case "painted_architectural":
      return new THREE.MeshStandardMaterial({
        ...base,
        roughness: 0.72,
        metalness: 0.08,
      });
    case "structural_steel":
      return new THREE.MeshStandardMaterial({
        ...base,
        roughness: 0.38,
        metalness: 0.75,
      });
    case "pv_silicon":
      return new THREE.MeshStandardMaterial({
        ...base,
        map: TEX.solarPanel,
        bumpMap: TEX.solarPanel,
        bumpScale: 0.012,
        roughness: 0.22,
        metalness: 0.65,
      });
    case "water_translucent":
      return new THREE.MeshPhysicalMaterial({
        ...base,
        roughness: 0.15,
        metalness: 0.1,
        transparent: true,
        opacity: opts.opacity ?? 0.85,
      });
    case "tank_glass_shell":
      return new THREE.MeshPhysicalMaterial({
        ...base,
        roughness: 0.1,
        metalness: 0.15,
        transparent: true,
        opacity: opts.opacity ?? 0.32,
        depthWrite: false,
      });
    case "emissive_indicator":
      return new THREE.MeshStandardMaterial({
        ...base,
        emissive: color,
        emissiveIntensity: opts.emissiveIntensity ?? 1.0,
        roughness: 0.28,
        metalness: 0.12,
        toneMapped: false,
      });
    default:
      return new THREE.MeshStandardMaterial(base);
  }
}

// ----------------------------------------------------------------------
// Helper: mesh with ref callback and transform
// ----------------------------------------------------------------------
function M({
  geometry,
  material,
  name,
  pos,
  rot,
  meshRef,
}: {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  name: string;
  pos?: [number, number, number];
  rot?: [number, number, number];
  meshRef?: (mesh: THREE.Mesh | null) => void;
}) {
  return (
    <mesh
      geometry={geometry}
      material={material}
      name={name}
      position={pos}
      rotation={rot}
      ref={meshRef}
    />
  );
}

// ----------------------------------------------------------------------
// Per-Viewport Material & InstancedMesh Bundle (isolated per tile)
// ----------------------------------------------------------------------
function createViewportAssets() {
  const mats = {
    terrainSurface: materialFor("terrain_matte", "#FFFFFF", {
      vertexColors: true,
      emissiveIntensity: 0.06,
    }),
    topsoilEarth: materialFor("cutaway_earth", "#FFFFFF", { vertexColors: true }),
    bedrockEarth: materialFor("cutaway_earth", "#FFFFFF", { vertexColors: true }),
    riverBridge: materialFor("concrete", "#B8BEC4"),
    riverBed: materialFor("cutaway_earth", "#FFFFFF", { vertexColors: true }),
    riverBanks: materialFor("terrain_matte", "#FFFFFF", { vertexColors: true }),
    roadNetwork: materialFor("asphalt", "#3B4248", {
      map: TEX.asphalt,
      bumpMap: TEX.asphalt,
      bumpScale: 0.01,
    }),
    roadCurbs: materialFor("concrete", "#B2B7BC"),
    roadStreetlights: materialFor("emissive_indicator", "#FFF6CC", {
      emissiveIntensity: 0.4,
    }),
    roadStreetlightPools: new THREE.MeshBasicMaterial({
      color: new THREE.Color("#FFE082"),
      map: TEX.lightPool,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
    roadMarkings: materialFor("painted_architectural", "#F1F5F9"),
    treeTrunks: materialFor("cutaway_earth", "#FFFFFF", { vertexColors: true }),
    foliageGreen: materialFor("terrain_matte", "#FFFFFF", { vertexColors: true }),

    concretePad: materialFor("concrete", "#C9C6BE", {
      emissiveIntensity: 0.1,
    }),
    cyanPadTrim: materialFor("emissive_indicator", "#00E5FF", {
      emissiveIntensity: 1.2,
    }),

    perimeterFence: materialFor("structural_steel", "#708694"),
    perimeterFenceMesh: new THREE.MeshStandardMaterial({
      color: new THREE.Color("#B0BEC5"),
      map: TEX.chainLink,
      transparent: true,
      alphaTest: 0.35,
      side: THREE.DoubleSide,
      roughness: 0.45,
      metalness: 0.65,
    }),
    gantryBusbars: materialFor("structural_steel", "#647887"),
    porcelainInsulators: materialFor("painted_architectural", "#7B4A2E", {
      roughness: 0.28,
      metalness: 0.12,
    }),

    transformerBody: materialFor("structural_steel", "#78909C"),
    radiatorFins: materialFor("structural_steel", "#37474F"),
    transformerGlow: materialFor("emissive_indicator", "#FF8F00"),
    warningRing: materialFor("emissive_indicator", "#00E5FF"),

    transmissionPylons: materialFor("structural_steel", "#64748B"),
    utilityBreaker: materialFor("emissive_indicator", "#00E5FF"),

    solarFrames: materialFor("structural_steel", "#64748B"),
    pvPanels: materialFor("pv_silicon", "#FFFFFF"),
    expRoofCopper: materialFor("painted_architectural", "#2A6F68", { roughness: 0.58, metalness: 0.25 }),
    expPondWater: materialFor("water_translucent", "#1F8CA8", { opacity: 0.88 }),
    expGreenhouseGlass: materialFor("tank_glass_shell", "#A5E8F5", { opacity: 0.34 }),

    bess0: materialFor("painted_architectural", "#E2E8F0", { emissiveIntensity: 0.14 }),
    bess1: materialFor("painted_architectural", "#E2E8F0", { emissiveIntensity: 0.14 }),
    bess2: materialFor("painted_architectural", "#E2E8F0", { emissiveIntensity: 0.14 }),
    bessVentsTrim: materialFor("painted_architectural", "#334155"),
    bessSocBar: materialFor("emissive_indicator", "#00E676"),
    bessSocHousing: materialFor("tank_glass_shell", "#B0BEC5", { opacity: 0.28 }),

    hospitalBuilding: materialFor("painted_architectural", "#F1F4F7", {
      emissiveIntensity: 0.2,
    }),
    hospitalWindows: materialFor("structural_steel", "#2E3F50", {
      roughness: 0.25,
      metalness: 0.45,
    }),
    hospitalAccent: materialFor("painted_architectural", "#D32F2F"),
    hospitalEntrance: materialFor("painted_architectural", "#F1F4F7", {
      emissiveIntensity: 0.15,
    }),
    hospitalLandscape: materialFor("terrain_matte", "#FFFFFF", {
      vertexColors: true,
    }),
    hospitalHelipadLights: materialFor("emissive_indicator", "#00E5FF", {
      emissiveIntensity: 1.5,
    }),
    helipadPad: materialFor("concrete", "#FFFFFF", {
      map: TEX.helipad,
      bumpMap: TEX.helipad,
      bumpScale: 0.01,
    }),
    telecomTower: materialFor("structural_steel", "#90A4AE"),

    dieselGenHousing: materialFor("painted_architectural", "#CFD8DC"),
    dieselGenTrim: materialFor("painted_architectural", "#263238"),
    genBeacon: materialFor("emissive_indicator", "#00E676"),

    homesLawn: materialFor("terrain_matte", "#6D9B50"),
    homesYardFences: materialFor("painted_architectural", "#A68B6B"),
    homesYardTrees: materialFor("terrain_matte", "#FFFFFF", { vertexColors: true }),
    homesRoof: materialFor("painted_architectural", "#455A64"),

    schoolBuilding: materialFor("painted_architectural", "#D88A5E"),
    schoolTrim: materialFor("painted_architectural", "#EFE5D8"),
    schoolWindows: materialFor("structural_steel", "#334155", {
      roughness: 0.28,
      metalness: 0.4,
    }),
    schoolTrees: materialFor("terrain_matte", "#FFFFFF", { vertexColors: true }),
    schoolClock: materialFor("painted_architectural", "#FFFFFF", {
      map: TEX.clockFace,
    }),

    warehouseBody: materialFor("painted_architectural", "#E2E8F0"),
    warehouseRoof: materialFor("painted_architectural", "#3B8E8C"),
    warehouseTrim: materialFor("structural_steel", "#37474F"),
    warehouseWindows: materialFor("structural_steel", "#334155", {
      roughness: 0.22,
      metalness: 0.35,
    }),
    loadingTrucks: materialFor("painted_architectural", "#F8FAFC"),
    coldStorageBeacon: materialFor("emissive_indicator", "#00E5FF"),

    evCanopy: materialFor("painted_architectural", "#F1F5F9"),
    evPedestal: materialFor("painted_architectural", "#334155"),
    evCars: materialFor("painted_architectural", "#FFFFFF", { vertexColors: true }),
    evCarTrim: materialFor("structural_steel", "#1E293B"),

    intakeWeir: materialFor("concrete", "#90A4AE"),
    pumpHouseBody: materialFor("painted_architectural", "#CBD5E1"),
    pumpHouseRoof: materialFor("painted_architectural", "#1E4E8C"),
    pumpGlow: materialFor("emissive_indicator", "#29B6F6"),

    tankLatticeLegs: materialFor("structural_steel", "#607D8B"),
    tankShell: materialFor("tank_glass_shell", "#B0BEC5", { opacity: 0.35 }),
    tankWaterFill: materialFor("emissive_indicator", "#29B6F6"),
    powerTubes: createPowerTubesMaterial(),
    powerPoles: materialFor("structural_steel", "#52606D"),
    powerCatenary: materialFor("emissive_indicator", "#FBBF24", { emissiveIntensity: 0.72 }),
    powerPulse: materialFor("emissive_indicator", "#FBBF24", { emissiveIntensity: 2.1 }),
    sportsCourt: materialFor("terrain_matte", "#2E7D5B"),
    ambulanceBody: materialFor("painted_architectural", "#F8FAFC"),
    ambulanceBeacon: materialFor("emissive_indicator", "#FF1744", { emissiveIntensity: 0.4 }),
    exhaustSmoke: new THREE.MeshStandardMaterial({
      color: new THREE.Color("#94A3B8"),
      roughness: 0.95,
      transparent: true,
      opacity: 0.52,
      depthWrite: false,
    }),
    tankMinRing: materialFor("emissive_indicator", "#00E676", { emissiveIntensity: 1.4 }),
    intakeWake0: new THREE.MeshBasicMaterial({
      color: new THREE.Color("#BAE6FD"),
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    intakeWake1: new THREE.MeshBasicMaterial({
      color: new THREE.Color("#BAE6FD"),
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
    trafficHeadlight: materialFor("emissive_indicator", "#FFF8E1", { emissiveIntensity: 0.5 }),
    trafficTaillight: materialFor("emissive_indicator", "#FF1744", { emissiveIntensity: 0.45 }),
  };

  // InstancedMesh: 6 Residential Houses centered inside ASSET_POS.homes
  const wallHexes = ["#E6B86A", "#7DA2C4", "#C97A7E"];
  const homesWallMat = materialFor("painted_architectural", "#FFFFFF", {
    map: TEX.houseFacade,
    bumpMap: TEX.houseFacade,
    bumpScale: 0.012,
    emissive: new THREE.Color("#FFD54F"),
    emissiveMap: TEX.houseEmissive,
    emissiveIntensity: 0.85,
  });

  const homesInst = new THREE.InstancedMesh(
    GEO.houseBody.clone(),
    homesWallMat,
    6,
  );
  homesInst.name = "residential_houses_instanced";

  const homesRoofInst = new THREE.InstancedMesh(
    GEO.houseRoof,
    mats.homesRoof,
    6,
  );
  homesRoofInst.name = "residential_houses_roofs";

  const homeColors = new Float32Array(6 * 3);
  const dummy = new THREE.Object3D();
  for (let i = 0; i < 6; i++) {
    const x = ASSET_POS.homes[0] - 3.0 + (i % 3) * 3.0;
    const y = 1.0;
    const z = ASSET_POS.homes[2] - 1.4 + Math.floor(i / 3) * 2.8;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, i >= 3 ? Math.PI : 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    homesInst.setMatrixAt(i, dummy.matrix);
    homesRoofInst.setMatrixAt(i, dummy.matrix);

    const c = new THREE.Color(wallHexes[i % 3]);
    homeColors[i * 3] = c.r;
    homeColors[i * 3 + 1] = c.g;
    homeColors[i * 3 + 2] = c.b;
  }
  homesInst.instanceMatrix.needsUpdate = true;
  homesRoofInst.instanceMatrix.needsUpdate = true;
  homesInst.geometry.setAttribute(
    "instanceColor",
    new THREE.InstancedBufferAttribute(homeColors, 3),
  );

  // InstancedMesh: 6 EV Charging Bays inside ASSET_POS.evHub
  const evBayMat = materialFor("emissive_indicator", "#FFFFFF");

  const evBaysInst = new THREE.InstancedMesh(GEO.evBayGeo.clone(), evBayMat, 6);
  evBaysInst.name = "ev_bays_instanced";

  const evPedestalsInst = new THREE.InstancedMesh(
    GEO.evChargerPedestal,
    mats.evPedestal,
    6,
  );
  evPedestalsInst.name = "ev_charger_pedestals";

  // InstancedMesh: 6 EV Charging Stall Status Bars atop each charger pedestal
  const evStallBarMat = materialFor("emissive_indicator", "#FFFFFF");
  const evStallBarsInst = new THREE.InstancedMesh(GEO.evStallBarGeo, evStallBarMat, 6);
  evStallBarsInst.name = "ev_stall_status_bars";

  const bayColors = new Float32Array(6 * 3);
  const stallColors = new Float32Array(6 * 3);
  const cyan = new THREE.Color("#00E5FF");
  const emerald = new THREE.Color("#00E676");
  for (let i = 0; i < 6; i++) {
    const x = ASSET_POS.evHub[0] + (i - 2.5) * 1.48;
    const y = 0.05;
    const z = ASSET_POS.evHub[2];
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    evBaysInst.setMatrixAt(i, dummy.matrix);
    evPedestalsInst.setMatrixAt(i, dummy.matrix);

    dummy.position.set(x, 1.69, z - 1.12);
    dummy.updateMatrix();
    evStallBarsInst.setMatrixAt(i, dummy.matrix);

    bayColors[i * 3] = cyan.r;
    bayColors[i * 3 + 1] = cyan.g;
    bayColors[i * 3 + 2] = cyan.b;

    stallColors[i * 3] = emerald.r;
    stallColors[i * 3 + 1] = emerald.g;
    stallColors[i * 3 + 2] = emerald.b;
  }
  evBaysInst.instanceMatrix.needsUpdate = true;
  evPedestalsInst.instanceMatrix.needsUpdate = true;
  evStallBarsInst.instanceMatrix.needsUpdate = true;
  evBaysInst.geometry.setAttribute(
    "instanceColor",
    new THREE.InstancedBufferAttribute(bayColors, 3),
  );
  evStallBarsInst.instanceColor = new THREE.InstancedBufferAttribute(stallColors, 3);

  // Moving Town Traffic (4 instanced sedans with white headlights + red taillights)
  const trafficMat = materialFor("painted_architectural", "#FFFFFF");
  const trafficInst = new THREE.InstancedMesh(GEO.trafficCarBody, trafficMat, 4);
  trafficInst.name = "town_traffic_vehicles";
  const trafficHeadInst = new THREE.InstancedMesh(GEO.trafficHeadlightBar, mats.trafficHeadlight, 4);
  trafficHeadInst.name = "town_traffic_headlights";
  const trafficTailInst = new THREE.InstancedMesh(GEO.trafficTaillightBar, mats.trafficTaillight, 4);
  trafficTailInst.name = "town_traffic_taillights";
  const trafficColors = ["#2563EB", "#F8FAFC", "#EA580C", "#0D9488"];
  for (let i = 0; i < 4; i++) {
    trafficInst.setColorAt(i, new THREE.Color(trafficColors[i]));
  }
  if (trafficInst.instanceColor) trafficInst.instanceColor.needsUpdate = true;

  return {
    mats,
    homesWallMat,
    evBayMat,
    evStallBarMat,
    trafficMat,
    homesInst,
    homesRoofInst,
    homeColors,
    evBaysInst,
    evPedestalsInst,
    evStallBarsInst,
    stallColors,
    bayColors,
    trafficInst,
    trafficHeadInst,
    trafficTailInst,
  };
}

// ----------------------------------------------------------------------
// Main Assets component
// ----------------------------------------------------------------------
interface AssetsProps {
  state: MicrogridState | null;
  /** Override hotspot_c for candidate tiles: worst-case peak */
  worstCaseHotspot?: number;
  /** Interpolated sim_hour for consistent day/night across all viewports */
  simHourRender?: number;
  /** When true, read live state + sim_hour directly from useAppStore inside useFrame (zero React re-renders on tick). */
  liveMode?: boolean;
  /** Optional mutable refs for zero-rerender updates (e.g. TrajectoryPlayer / Viewport). */
  stateRef?: React.MutableRefObject<MicrogridState | null>;
  worstCaseHotspotRef?: React.MutableRefObject<number | undefined>;
}

export function Assets({
  state,
  worstCaseHotspot,
  simHourRender,
  liveMode = false,
  stateRef,
  worstCaseHotspotRef,
}: AssetsProps) {
  const bundle = useMemo(() => createViewportAssets(), []);

  useEffect(() => {
    return () => {
      bundle.homesInst.geometry.dispose();
      bundle.evBaysInst.geometry.dispose();
      bundle.homesWallMat.dispose();
      bundle.evBayMat.dispose();
      bundle.evStallBarMat.dispose();
      bundle.trafficMat.dispose();
      Object.values(bundle.mats).forEach((m) => m.dispose());
    };
  }, [bundle]);

  const refs = useRef<MeshRefs>({
    evBays: bundle.evBaysInst,
    evBaysInstanceColors: bundle.bayColors,
    homes: bundle.homesInst,
    homesInstanceColors: bundle.homeColors,
    bessVents: [null, null, null],
    streetPointLights: [null, null, null, null, null, null],
  });

  const uv = useRef<UvOffsets>({
    powerTubes: { current: 0 },
    waterPipes: { current: 0 },
  });

  const powerPulsesRef = useRef<THREE.InstancedMesh | null>(null);
  const powerPulseOffsetRef = useRef(0);
  const powerPulseGeo = useMemo(() => new THREE.SphereGeometry(0.11, 10, 8), []);
  const pulseDummy = useMemo(() => new THREE.Object3D(), []);
  const pulseTmp = useMemo(() => new THREE.Vector3(), []);

  // Suggestion 1/2/4 live refs
  const condenserFansRef = useRef<(THREE.Mesh | null)[]>([null, null]);
  const xfmrFansRef = useRef<(THREE.Mesh | null)[]>([null, null, null, null, null, null]);
  const ctrlHvacFansRef = useRef<(THREE.Mesh | null)[]>([null, null]);
  const genExhaustRef = useRef<THREE.InstancedMesh | null>(null);
  const exhaustPhaseRef = useRef(0);
  const trafficPhaseRef = useRef(0);
  const pumpWakeRefs = useRef<(THREE.Mesh | null)[]>([null, null]);
  const wakePhaseRef = useRef(0);
  const tankMinRingRef = useRef<THREE.Mesh | null>(null);
  const ambulanceBeaconRef = useRef<THREE.Mesh | null>(null);
  const radiatorFinsRef = useRef<THREE.Mesh | null>(null);

  useEffect(() => {
    return () => {
      powerPulseGeo.dispose();
    };
  }, [powerPulseGeo]);

  const clockRef = useRef(0);
  const { scene } = useThree();

  useFrame((_state, delta) => {
    clockRef.current += delta;
    let activeState = stateRef?.current ?? state;
    let activeSimHour = simHourRender;
    const activeWorstHotspot = worstCaseHotspotRef?.current ?? worstCaseHotspot;
    let running = true;
    let simSpeed = 1;

    if (liveMode) {
      const store = useAppStore.getState();
      activeState = store.state;
      running = store.simRunning;
      simSpeed = store.simSpeed;
      if (activeState?.sim_hour !== undefined) {
        if (store.simRunning) {
          const dt = Math.max(0, (performance.now() - store.lastTickTime) / 1000);
          activeSimHour = (activeState.sim_hour + (dt * store.simSpeed) / 60) % 24;
        } else {
          activeSimHour = activeState.sim_hour;
        }
      }
    }

    if (!activeState) return;

    applyStateToMeshRefs(
      scene,
      refs.current,
      uv.current,
      activeState,
      clockRef.current,
      delta,
      activeWorstHotspot,
      activeSimHour,
      // Task 2: soft-pulse the assets related to warn/breach guardrails.
      guardrailAssetStatusesFromState(activeState),
    );

    // Animate power flow particles along active grid trunk & BESS branch
    const pInst = powerPulsesRef.current;
    if (pInst) {
      const fault =
        activeState.line_b_fault ||
        activeState.line_b_pu > 1.0 ||
        activeState.line_c_pu > 1.0;
      const pulseMat = mats.powerPulse as THREE.MeshStandardMaterial;
      pulseMat.emissive.set(
        fault ? "#FF1744" : activeState.bess_kw > 0 ? "#00E676" : "#FBBF24",
      );
      const speedMult = running ? (0.4 + Math.min(2.2, simSpeed / 10)) : 0;
      powerPulseOffsetRef.current =
        (powerPulseOffsetRef.current + delta * (0.2 + 0.55 * activeState.load_pu) * speedMult) % 1000;

      let idx = 0;
      const curves = GEO.powerCurves;
      for (let ci = 0; ci < curves.length; ci++) {
        const c = curves[ci];
        for (let k = 0; k < 5; k++) {
          const rawU = (k / 5 + powerPulseOffsetRef.current * (ci === 1 && activeState.bess_kw > 0 ? -0.32 : 0.32)) % 1;
          const u = rawU < 0 ? rawU + 1 : rawU;
          c.getPointAt(u, pulseTmp);
          pulseDummy.position.copy(pulseTmp);
          pulseDummy.scale.setScalar(activeState.outage_active && ci === 0 ? 0.01 : 1.0);
          pulseDummy.updateMatrix();
          pInst.setMatrixAt(idx++, pulseDummy.matrix);
        }
      }
      pInst.instanceMatrix.needsUpdate = true;
    }

    // --- Suggestion 1: Condenser fans, Transformer radiator fans + thermal fins, Generator exhaust ---
    const animSpeed = running ? 0.5 + Math.min(2.5, simSpeed / 8) : 0;
    const hotspotNow = activeWorstHotspot ?? activeState.hotspot_c;

    // Cold storage rooftop condenser fans
    const cFanRate = activeState.outage_active ? 0 : activeState.cold_storage_curtailed ? 3.5 : 9.0;
    for (let i = 0; i < condenserFansRef.current.length; i++) {
      const m = condenserFansRef.current[i];
      if (m) m.rotation.y += delta * cFanRate * animSpeed;
    }

    // Transformer cooling shroud fans (ramp up smoothly above 85 C)
    const xFanRate = 3.0 + Math.max(0, Math.min(1, (hotspotNow - 82) / 22)) * 12.0;
    for (let i = 0; i < xfmrFansRef.current.length; i++) {
      const m = xfmrFansRef.current[i];
      if (m) m.rotation.z += delta * xFanRate * animSpeed;
    }

    // NE-02 Telemetry Control Center rooftop HVAC cooling fans
    const hvacRate = activeState.outage_active ? 2.5 : 8.5;
    for (let i = 0; i < ctrlHvacFansRef.current.length; i++) {
      const m = ctrlHvacFansRef.current[i];
      if (m) m.rotation.y += delta * hvacRate * Math.max(0.4, animSpeed);
    }

    // Transformer radiator fin thermal color shift above 90 C
    if (radiatorFinsRef.current) {
      const rMat = radiatorFinsRef.current.material as THREE.MeshStandardMaterial;
      const heat = Math.max(0, Math.min(1, (hotspotNow - 90) / 18));
      rMat.emissive.set(hotspotNow > 105 ? "#FF1744" : "#FF6200");
      rMat.emissiveIntensity = heat * (hotspotNow > 105 ? 1.35 : 0.85);
    }

    // Generator exhaust plumes (visible & rising only when gen_active)
    const exInst = genExhaustRef.current;
    if (exInst) {
      if (activeState.gen_active) {
        exhaustPhaseRef.current = (exhaustPhaseRef.current + delta * 0.55 * Math.max(0.5, animSpeed)) % 1000;
        const sx = ASSET_POS.generator[0] - 1.22;
        const sy = 2.86;
        const sz = ASSET_POS.generator[2] - 0.18;
        for (let i = 0; i < 6; i++) {
          const p = (i / 6 + exhaustPhaseRef.current) % 1;
          pulseDummy.position.set(sx - p * 0.55, sy + p * 2.25, sz + Math.sin(p * 6 + i) * 0.14);
          const sc = (0.35 + p * 0.95) * (1 - p * 0.45);
          pulseDummy.scale.setScalar(sc);
          pulseDummy.rotation.set(0, 0, 0);
          pulseDummy.updateMatrix();
          exInst.setMatrixAt(i, pulseDummy.matrix);
        }
      } else {
        pulseDummy.scale.setScalar(0.001);
        pulseDummy.position.set(0, -10, 0);
        pulseDummy.updateMatrix();
        for (let i = 0; i < 6; i++) exInst.setMatrixAt(i, pulseDummy.matrix);
      }
      exInst.instanceMatrix.needsUpdate = true;
    }

    // --- Suggestion 2: Moving town traffic + night headlights/taillights + ambulance beacon ---
    if (liveMode) {
      const stormSlow = 1 - 0.45 * Math.max(0, Math.min(1, activeState.storm_intensity ?? 0));
      const roadRate = running ? (0.045 + Math.min(0.14, simSpeed * 0.012)) * stormSlow : 0;
      trafficPhaseRef.current = (trafficPhaseRef.current + delta * roadRate) % 1000;

      // Parametric perimeter clockwise road loop driven by TRAFFIC_LOOP
      const loopW = TRAFFIC_LOOP.maxX - TRAFFIC_LOOP.minX;
      const loopH = TRAFFIC_LOOP.maxZ - TRAFFIC_LOOP.minZ;
      const loopPerim = 2 * (loopW + loopH);
      for (let i = 0; i < 3; i++) {
        const u = (trafficPhaseRef.current + i * 0.333) % 1;
        const d = u * loopPerim;
        let vx = 0;
        let vz = 0;
        let rotY = 0;
        if (d < loopW) {
          vx = TRAFFIC_LOOP.minX + d;
          vz = TRAFFIC_LOOP.minZ;
          rotY = Math.PI / 2; // East +X
        } else if (d < loopW + loopH) {
          vx = TRAFFIC_LOOP.maxX;
          vz = TRAFFIC_LOOP.minZ + (d - loopW);
          rotY = 0; // South +Z
        } else if (d < 2 * loopW + loopH) {
          vx = TRAFFIC_LOOP.maxX - (d - loopW - loopH);
          vz = TRAFFIC_LOOP.maxZ;
          rotY = -Math.PI / 2; // West -X
        } else {
          vx = TRAFFIC_LOOP.minX;
          vz = TRAFFIC_LOOP.maxZ - (d - 2 * loopW - loopH);
          rotY = Math.PI; // North -Z
        }
        pulseDummy.position.set(vx, 0.02, vz);
        pulseDummy.rotation.set(0, rotY, 0);
        pulseDummy.scale.setScalar(1);
        pulseDummy.updateMatrix();
        bundle.trafficInst.setMatrixAt(i, pulseDummy.matrix);
        bundle.trafficHeadInst.setMatrixAt(i, pulseDummy.matrix);
        bundle.trafficTailInst.setMatrixAt(i, pulseDummy.matrix);
      }

      // Vehicle 4: River bridge shuttle back-and-forth across BRIDGE_Z
      const ub = (trafficPhaseRef.current * 1.15 + 0.5) % 1;
      const bSpan = TRAFFIC_LOOP.bridgeMaxX - TRAFFIC_LOOP.bridgeMinX;
      let bx = 0;
      let bz = BRIDGE_Z + 0.78;
      let brot = Math.PI / 2;
      if (ub < 0.5) {
        bx = TRAFFIC_LOOP.bridgeMinX + ub * 2 * bSpan;
        bz = BRIDGE_Z + 0.78;
        brot = Math.PI / 2;
      } else {
        bx = TRAFFIC_LOOP.bridgeMaxX - (ub - 0.5) * 2 * bSpan;
        bz = BRIDGE_Z - 0.78;
        brot = -Math.PI / 2;
      }
      const onBridge = bx >= BRIDGE_SPAN_X[0] && bx <= BRIDGE_SPAN_X[1] ? 0.32 : 0.02;
      pulseDummy.position.set(bx, onBridge, bz);
      pulseDummy.rotation.set(0, brot, 0);
      pulseDummy.scale.setScalar(1);
      pulseDummy.updateMatrix();
      bundle.trafficInst.setMatrixAt(3, pulseDummy.matrix);
      bundle.trafficHeadInst.setMatrixAt(3, pulseDummy.matrix);
      bundle.trafficTailInst.setMatrixAt(3, pulseDummy.matrix);

      bundle.trafficInst.instanceMatrix.needsUpdate = true;
      bundle.trafficHeadInst.instanceMatrix.needsUpdate = true;
      bundle.trafficTailInst.instanceMatrix.needsUpdate = true;

      const nMix = nightFactor(activeSimHour);
      (mats.trafficHeadlight as THREE.MeshStandardMaterial).emissiveIntensity = 0.4 + 3.4 * nMix;
      (mats.trafficTaillight as THREE.MeshStandardMaterial).emissiveIntensity = 0.4 + 2.2 * nMix;
    }

    // Hospital ambulance emergency beacon pulse when stressed or islanded
    if (ambulanceBeaconRef.current) {
      const abMat = ambulanceBeaconRef.current.material as THREE.MeshStandardMaterial;
      const alert = activeState.outage_active || hotspotNow > 95 || (activeState.storm_intensity ?? 0) > 0.5;
      if (alert) {
        const flash = Math.sin(clockRef.current * 9.0) > 0;
        abMat.emissive.set(flash ? "#FF1744" : "#00E5FF");
        abMat.emissiveIntensity = 3.2;
      } else {
        abMat.emissive.set("#FF1744");
        abMat.emissiveIntensity = 0.35;
      }
    }

    // --- Suggestion 4: Pump river intake wake rings, Tank 2.4 m datum ring & EV stall bars ---
    const pRate = activeState.intake_restricted ? 0 : activeState.pump_pct;
    wakePhaseRef.current = (wakePhaseRef.current + delta * (0.4 + 1.2 * pRate) * (running ? 1 : 0)) % 1000;
    for (let i = 0; i < pumpWakeRefs.current.length; i++) {
      const m = pumpWakeRefs.current[i];
      if (!m) continue;
      if (pRate <= 0.02) {
        m.visible = false;
      } else {
        m.visible = true;
        const ph = (wakePhaseRef.current + i * 0.5) % 1;
        m.scale.setScalar(0.55 + ph * 1.45);
        (m.material as THREE.MeshBasicMaterial).opacity = (1 - ph) * 0.55 * pRate;
      }
    }

    if (tankMinRingRef.current) {
      const tmMat = tankMinRingRef.current.material as THREE.MeshStandardMaterial;
      const lowTank = activeState.tank_m < activeState.tank_min_m;
      tmMat.emissive.set(lowTank ? "#FF1744" : "#00E676");
      tmMat.emissiveIntensity = lowTank ? 2.4 + Math.sin(clockRef.current * 6) * 0.8 : 1.1;
    }

    // EV stall power bars (6 bars atop pedestals: dimmed from bay 6 down proportionally to ev_throttle_pct)
    const activeStalls = activeState.outage_active
      ? 0
      : Math.max(0, 6 - Math.ceil((activeState.ev_throttle_pct ?? 0) * 6 - 1e-9));
    for (let i = 0; i < 6; i++) {
      const active = i < activeStalls;
      const hex = activeState.outage_active ? "#1E293B" : active ? "#00E676" : "#FF9100";
      bundle.evStallBarsInst.setColorAt(i, new THREE.Color(hex));
    }
    if (bundle.evStallBarsInst.instanceColor) bundle.evStallBarsInst.instanceColor.needsUpdate = true;
  });

  const { mats } = bundle;

  return (
    <>
      {/* 01 Terrain Slab (88 x 70 x 2.2) */}
      <group name="01_terrain_slab">
        <M
          geometry={GEO.terrainTop}
          material={mats.terrainSurface}
          name="terrain_surface"
          pos={[0, 0, 0]}
          meshRef={(m) => (refs.current.terrainSlab = m ?? null)}
        />
        <M
          geometry={GEO.terrainTopsoil}
          material={mats.topsoilEarth}
          name="terrain_cutaway_topsoil"
          pos={[0, 0, 0]}
        />
        <M
          geometry={GEO.terrainBedrock}
          material={mats.bedrockEarth}
          name="terrain_cutaway_earth"
          pos={[0, 0, 0]}
        />
        <M
          geometry={GEO.riverBed}
          material={mats.riverBed}
          name="river_channel_bed"
          pos={[0, 0, 0]}
        />
        <M
          geometry={GEO.riverBanks}
          material={mats.riverBanks}
          name="river_channel_banks"
          pos={[0, 0, 0]}
        />
        <M
          geometry={GEO.riverBridge}
          material={mats.riverBridge}
          name="river_road_bridge"
          pos={[0, 0, 0]}
        />
        <RiverWater
          state={state}
          liveMode={liveMode}
          stateRef={stateRef}
          meshRef={(m) => (refs.current.riverChannel = m ?? null)}
        />
        <M
          geometry={GEO.roadSurface}
          material={mats.roadNetwork}
          name="road_network"
          pos={[0, 0.012, 0]}
        />
        <M
          geometry={GEO.roadCurbs}
          material={mats.roadCurbs}
          name="road_curbs"
          pos={[0, 0.002, 0]}
        />
        <M
          geometry={GEO.roadStreetlights}
          material={mats.roadStreetlights}
          name="road_streetlights"
          pos={[0, 0.002, 0]}
          meshRef={(m) => (refs.current.roadNetwork = m ?? null)}
        />
        <M
          geometry={GEO.roadStreetlightPools}
          material={mats.roadStreetlightPools}
          name="road_streetlight_pools"
          pos={[0, 0.004, 0]}
          meshRef={(m) => (refs.current.streetlightPools = m ?? null)}
        />
        {liveMode && (
          <group name="night_street_point_lights">
            {[
              [ROADS.westX, 3.4, ROADS.northZ + 2.0],
              [ROADS.eastX, 3.4, ROADS.northZ + 2.0],
              [ROADS.westX, 3.4, ROADS.midZ + 2.0],
              [ROADS.eastX, 3.4, ROADS.midZ + 2.0],
              [ROADS.outerX - 4.0, 3.4, ROADS.midZ + 2.0],
              [BRIDGE_CENTER_X - 4.0, 3.6, BRIDGE_Z - 2.0],
            ].map(([lx, ly, lz], i) => (
              <pointLight
                key={i}
                ref={(pl) => {
                  if (refs.current.streetPointLights) {
                    refs.current.streetPointLights[i] = pl;
                  }
                }}
                position={[lx, ly, lz]}
                color="#FFDFA8"
                intensity={0}
                distance={18}
                decay={1.5}
              />
            ))}
          </group>
        )}
        <M
          geometry={GEO.roadMarkings}
          material={mats.roadMarkings}
          name="road_lane_markings"
          pos={[0, 0.02, 0]}
        />
        <M
          geometry={GEO.terrainTreeTrunks}
          material={mats.treeTrunks}
          name="terrain_tree_trunks"
          pos={[0, 0, 0]}
        />
        <M
          geometry={GEO.terrainTrees}
          material={mats.foliageGreen}
          name="terrain_foliage_trees"
          pos={[0, 0, 0]}
        />
        <group name="modular_expansion_sectors">
          <M
            geometry={GEO.expansionPads}
            material={mats.concretePad}
            name="expansion_sector_pads"
            pos={[0, 0, 0]}
          />
          {/* Plot 0: NE-02 Grid Control & Telemetry Operations Center */}
          <M
            geometry={GEO.expCtrlSteel}
            material={mats.gantryBusbars}
            name="expansion_control_steel"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.expCtrlWhite}
            material={mats.bess0}
            name="expansion_control_building"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.expCtrlWindows}
            material={mats.roadStreetlights}
            name="expansion_control_windows"
            pos={[0, 0, 0]}
          />
          {GEO.ctrlHvacPositions.map(([hx, hy, hz], i) => (
            <M
              key={i}
              geometry={GEO.fanRotorCross}
              material={mats.evCarTrim}
              name={`expansion_control_hvac_fan_${i}`}
              pos={[hx, hy, hz]}
              meshRef={(m) => (ctrlHvacFansRef.current[i] = m ?? null)}
            />
          ))}
          {/* Plot 1: West Riverbank Community Gazebo & Bio-Retention Pond */}
          <M
            geometry={GEO.expParkStone}
            material={mats.roadCurbs}
            name="expansion_park_stonework"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.expParkWood}
            material={mats.porcelainInsulators}
            name="expansion_park_timber_gazebo"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.expParkRoof}
            material={mats.expRoofCopper}
            name="expansion_park_gazebo_roof"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.expParkFoliage}
            material={mats.foliageGreen}
            name="expansion_park_shrubs"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.parkPondWater}
            material={mats.expPondWater}
            name="expansion_park_reflection_pond"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.parkLantern}
            material={mats.roadStreetlights}
            name="expansion_park_gazebo_lantern"
            pos={[0, 0, 0]}
          />
          {/* Plot 2: South-East Solar Hydroponic Greenhouse & Vertical Farm */}
          <M
            geometry={GEO.expGreenhouseSteel}
            material={mats.perimeterFence}
            name="expansion_greenhouse_frame"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.expGreenhouseCrops}
            material={mats.foliageGreen}
            name="expansion_greenhouse_crops"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.expGreenhouseLights}
            material={mats.roadStreetlights}
            name="expansion_greenhouse_grow_lights"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.expGreenhouseGlass}
            material={mats.expGreenhouseGlass}
            name="expansion_greenhouse_glass"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.expGreenhouseSilos}
            material={mats.bess0}
            name="expansion_greenhouse_silos"
            pos={[0, 0, 0]}
          />
          <M
            geometry={GEO.ghShedRoof}
            material={mats.expRoofCopper}
            name="expansion_greenhouse_shed_roof"
            pos={[0, 0, 0]}
          />
        </group>
      </group>

      {/* 02 Substation Yard */}
      <group name="02_substation_yard">
        <M
          geometry={GEO.substationPad}
          material={mats.concretePad}
          name="concrete_pad"
          pos={[ASSET_POS.substation[0], 0.12, ASSET_POS.substation[2]]}
          meshRef={(m) => (refs.current.substationPad = m ?? null)}
        />
        <M
          geometry={GEO.substationCyanTrim}
          material={mats.cyanPadTrim}
          name="substation_cyan_trim"
          pos={ASSET_POS.substation}
        />
        <M
          geometry={GEO.perimeterFence}
          material={mats.perimeterFence}
          name="perimeter_fence"
          pos={[ASSET_POS.substation[0], 0.24, ASSET_POS.substation[2]]}
        />
        <M
          geometry={GEO.perimeterFenceMesh}
          material={mats.perimeterFenceMesh}
          name="perimeter_fence_mesh"
          pos={[ASSET_POS.substation[0], 0.24, ASSET_POS.substation[2]]}
        />
        <M
          geometry={GEO.gantryBusbars}
          material={mats.gantryBusbars}
          name="gantry_busbars"
          pos={[ASSET_POS.substation[0], 0.24, ASSET_POS.substation[2]]}
        />
        <M
          geometry={GEO.substationInsulators}
          material={mats.porcelainInsulators}
          name="substation_insulators"
          pos={[ASSET_POS.substation[0], 0.24, ASSET_POS.substation[2]]}
        />
        <M
          geometry={GEO.substationClampGlow}
          material={mats.cyanPadTrim}
          name="substation_clamp_glow"
          pos={[ASSET_POS.substation[0], 0.24, ASSET_POS.substation[2]]}
        />
      </group>

      {/* 03 Transformer 1MVA */}
      <group name="03_transformer_1mva">
        <M
          geometry={GEO.transformerBody}
          material={mats.transformerBody}
          name="transformer_body"
          pos={[ASSET_POS.transformer[0], 0.24, ASSET_POS.transformer[2]]}
          meshRef={(m) => (refs.current.transformerBody = m ?? null)}
        />
        <M
          geometry={GEO.transformerBushings}
          material={mats.porcelainInsulators}
          name="transformer_bushings"
          pos={[ASSET_POS.transformer[0], 0.24, ASSET_POS.transformer[2]]}
        />
        <M
          geometry={GEO.radiatorFins}
          material={mats.radiatorFins}
          name="radiator_fins"
          pos={[ASSET_POS.transformer[0], 0.24, ASSET_POS.transformer[2]]}
          meshRef={(m) => (radiatorFinsRef.current = m ?? null)}
        />
        {[
          [-0.72, 1.36, 1.18],
          [0.0, 1.36, 1.18],
          [0.72, 1.36, 1.18],
          [-0.72, 1.36, -1.18],
          [0.0, 1.36, -1.18],
          [0.72, 1.36, -1.18],
        ].map(([fx, fy, fz], i) => (
          <M
            key={i}
            geometry={GEO.xfmrFanRotorCross}
            material={mats.evCarTrim}
            name={`xfmr_cooling_fan_${i}`}
            pos={[ASSET_POS.transformer[0] + fx, fy, ASSET_POS.transformer[2] + fz]}
            meshRef={(m) => (xfmrFansRef.current[i] = m ?? null)}
          />
        ))}
        <M
          geometry={GEO.windingGlow}
          material={mats.transformerGlow}
          name="transformer_winding_glow"
          pos={[ASSET_POS.transformer[0], 0.24, ASSET_POS.transformer[2]]}
          meshRef={(m) => (refs.current.transformerGlow = m ?? null)}
        />
        <M
          geometry={GEO.warningRing}
          material={mats.warningRing}
          name="warning_ring"
          pos={[ASSET_POS.transformer[0], 0.3, ASSET_POS.transformer[2]]}
          rot={[-Math.PI / 2, 0, 0]}
          meshRef={(m) => (refs.current.warningRing = m ?? null)}
        />
      </group>

      {/* 04 Utility Tie */}
      <group name="04_utility_tie">
        <M
          geometry={GEO.utilityPad}
          material={mats.concretePad}
          name="utility_pad"
          pos={ASSET_POS.utilityTie}
        />
        <M
          geometry={GEO.utilityCyanTrim}
          material={mats.cyanPadTrim}
          name="utility_cyan_trim"
          pos={ASSET_POS.utilityTie}
        />
        <M
          geometry={GEO.transmissionPylons}
          material={mats.transmissionPylons}
          name="transmission_pylons"
          pos={ASSET_POS.utilityTie}
        />
        <M
          geometry={GEO.utilityInsulators}
          material={mats.porcelainInsulators}
          name="utility_insulators"
          pos={ASSET_POS.utilityTie}
        />
        <M
          geometry={GEO.utilityBreaker}
          material={mats.utilityBreaker}
          name="utility_breaker_status"
          pos={[ASSET_POS.utilityTie[0] + 0.95, 0.84, ASSET_POS.utilityTie[2] + 1.02]}
          meshRef={(m) => (refs.current.utilityBreaker = m ?? null)}
        />
      </group>

      {/* 05 Solar Array */}
      <group name="05_solar_array">
        <M
          geometry={GEO.solarPad}
          material={mats.concretePad}
          name="solar_pad"
          pos={[ASSET_POS.solar[0], 0.11, ASSET_POS.solar[2]]}
        />
        <M
          geometry={GEO.solarCyanTrim}
          material={mats.cyanPadTrim}
          name="solar_cyan_trim"
          pos={ASSET_POS.solar}
        />
        <M
          geometry={GEO.solarFrames}
          material={mats.solarFrames}
          name="solar_frames"
          pos={ASSET_POS.solar}
        />
        <M
          geometry={GEO.pvPanels}
          material={mats.pvPanels}
          name="pv_panels_emissive"
          pos={ASSET_POS.solar}
          meshRef={(m) => (refs.current.solarPanels = m ?? null)}
        />
        <M
          geometry={GEO.solarCombinerGlow}
          material={mats.cyanPadTrim}
          name="solar_combiner_display"
          pos={[ASSET_POS.solar[0], 0.61, ASSET_POS.solar[2]]}
        />
      </group>

      {/* 06 Battery BESS */}
      <group name="06_battery_bess">
        <M
          geometry={GEO.bessPad}
          material={mats.concretePad}
          name="bess_pad"
          pos={[ASSET_POS.bess[0], 0.11, ASSET_POS.bess[2]]}
        />
        <M
          geometry={GEO.bessCyanTrim}
          material={mats.cyanPadTrim}
          name="bess_cyan_trim"
          pos={ASSET_POS.bess}
        />
        {[0, 1, 2].map((i) => {
          const cx = ASSET_POS.bess[0] - 0.3 + (i - 1) * 2.1;
          const containerMats = [mats.bess0, mats.bess1, mats.bess2];
          return (
            <group key={i}>
              <M
                geometry={GEO.bessContainer}
                material={containerMats[i]}
                name={`bess_containers_${i}`}
                pos={[cx, 0, ASSET_POS.bess[2]]}
                meshRef={(m) => {
                  if (!refs.current.bessVents) {
                    refs.current.bessVents = [null, null, null];
                  }
                  refs.current.bessVents[i] = m ?? null;
                }}
              />
              <M
                geometry={GEO.bessVents}
                material={mats.bessVentsTrim}
                name={`bess_container_vents_${i}`}
                pos={[cx, 0, ASSET_POS.bess[2]]}
              />
              <M
                geometry={GEO.bessDoorLed}
                material={mats.cyanPadTrim}
                name={`bess_door_led_${i}`}
                pos={[cx + 0.42, 1.05, ASSET_POS.bess[2] + 1.82]}
              />
            </group>
          );
        })}
        <M
          geometry={GEO.bessSocHousing}
          material={mats.bessSocHousing}
          name="bess_soc_housing"
          pos={[ASSET_POS.bess[0] + 3.0, 1.65, ASSET_POS.bess[2]]}
        />
        <M
          geometry={GEO.bessSocBar}
          material={mats.bessSocBar}
          name="bess_soc_bar"
          pos={[ASSET_POS.bess[0] + 3.0, 1.6, ASSET_POS.bess[2]]}
          meshRef={(m) => (refs.current.bessSocBar = m ?? null)}
        />
      </group>

      {/* 07 Hospital Tier 1 + Ambulance Bay */}
      <group name="07_hospital_tier1">
        <M
          geometry={GEO.hospitalPad}
          material={mats.concretePad}
          name="hospital_pad"
          pos={[ASSET_POS.hospital[0], 0.12, ASSET_POS.hospital[2]]}
        />
        <M
          geometry={GEO.hospitalCyanTrim}
          material={mats.cyanPadTrim}
          name="hospital_cyan_trim"
          pos={ASSET_POS.hospital}
        />
        <M
          geometry={GEO.hospitalBuilding}
          material={mats.hospitalBuilding}
          name="hospital_building"
          pos={ASSET_POS.hospital}
          meshRef={(m) => (refs.current.hospitalBuilding = m ?? null)}
        />
        <M
          geometry={GEO.hospitalWindows}
          material={mats.hospitalWindows}
          name="hospital_windows"
          pos={ASSET_POS.hospital}
          meshRef={(m) => (refs.current.hospitalWindows = m ?? null)}
        />
        <M
          geometry={GEO.hospitalCross}
          material={mats.hospitalAccent}
          name="hospital_medical_cross"
          pos={ASSET_POS.hospital}
        />
        <M
          geometry={GEO.hospitalEntrance}
          material={mats.hospitalEntrance}
          name="hospital_entrance"
          pos={ASSET_POS.hospital}
        />
        <M
          geometry={GEO.hospitalLandscape}
          material={mats.hospitalLandscape}
          name="hospital_landscaping"
          pos={ASSET_POS.hospital}
        />
        <M
          geometry={GEO.hospitalHelipadLights}
          material={mats.hospitalHelipadLights}
          name="hospital_helipad_lights"
          pos={ASSET_POS.hospital}
        />
        <M
          geometry={GEO.helipadPad}
          material={mats.helipadPad}
          name="helipad_pad"
          pos={[ASSET_POS.hospital[0] + 0.15, 4.38, ASSET_POS.hospital[2] - 0.8]}
          meshRef={(m) => (refs.current.helipad = m ?? null)}
        />
        <M
          geometry={GEO.telecomTower}
          material={mats.telecomTower}
          name="clinic_telecom_tower"
          pos={[ASSET_POS.hospital[0] + 2.55, 2.95, ASSET_POS.hospital[2] - 0.55]}
          meshRef={(m) => (refs.current.telecomTower = m ?? null)}
        />
        <group
          name="hospital_ambulance_group"
          position={[ASSET_POS.hospital[0] + 0.15, 0, ASSET_POS.hospital[2] + 4.35]}
          rotation={[0, Math.PI / 2, 0]}
        >
          <M
            geometry={GEO.hospitalAmbulance}
            material={mats.ambulanceBody}
            name="hospital_ambulance"
          />
          <M
            geometry={GEO.hospitalAmbulanceTrim}
            material={mats.evCarTrim}
            name="hospital_ambulance_trim"
          />
          <M
            geometry={GEO.hospitalAmbulanceRed}
            material={mats.hospitalAccent}
            name="hospital_ambulance_red"
          />
          <M
            geometry={GEO.ambulanceBeaconBar}
            material={mats.ambulanceBeacon}
            name="hospital_ambulance_beacon"
            pos={[1.02, 0.90, 0]}
            meshRef={(m) => (ambulanceBeaconRef.current = m ?? null)}
          />
        </group>
      </group>

      {/* 08 Dedicated Generator */}
      <group name="08_dedicated_generator">
        <M
          geometry={GEO.generatorPad}
          material={mats.concretePad}
          name="diesel_gen_pad"
          pos={[ASSET_POS.generator[0], 0.11, ASSET_POS.generator[2]]}
        />
        <M
          geometry={GEO.generatorCyanTrim}
          material={mats.cyanPadTrim}
          name="diesel_gen_cyan_trim"
          pos={ASSET_POS.generator}
        />
        <M
          geometry={GEO.generatorSkid}
          material={mats.dieselGenTrim}
          name="diesel_gen_skid"
          pos={ASSET_POS.generator}
        />
        <M
          geometry={GEO.generatorHousing}
          material={mats.dieselGenHousing}
          name="diesel_gen_housing"
          pos={ASSET_POS.generator}
          meshRef={(m) => (refs.current.genHousing = m ?? null)}
        />
        <M
          geometry={GEO.generatorBeacon}
          material={mats.genBeacon}
          name="gen_status_beacon"
          pos={[ASSET_POS.generator[0] + 1.15, 3.0, ASSET_POS.generator[2] - 0.62]}
          meshRef={(m) => (refs.current.genBeacon = m ?? null)}
        />
        <instancedMesh
          ref={genExhaustRef}
          name="generator_exhaust_plume"
          args={[GEO.smokePuffGeo, mats.exhaustSmoke, 6]}
        />
      </group>

      {/* 09 Homes Block — InstancedMesh for 6 houses */}
      <group name="09_homes_block">
        <M
          geometry={GEO.homesPad}
          material={mats.concretePad}
          name="homes_pad"
          pos={[ASSET_POS.homes[0], 0.11, ASSET_POS.homes[2]]}
        />
        <M
          geometry={GEO.homesCyanTrim}
          material={mats.cyanPadTrim}
          name="homes_cyan_trim"
          pos={ASSET_POS.homes}
        />
        <M
          geometry={GEO.homesLawn}
          material={mats.homesLawn}
          name="homes_lawn"
          pos={[ASSET_POS.homes[0], 0.23, ASSET_POS.homes[2]]}
        />
        <M
          geometry={GEO.homesYardFences}
          material={mats.homesYardFences}
          name="homes_yard_fences"
          pos={[ASSET_POS.homes[0], 0.23, ASSET_POS.homes[2]]}
        />
        <M
          geometry={GEO.homesYardTrees}
          material={mats.homesYardTrees}
          name="homes_yard_trees"
          pos={ASSET_POS.homes}
        />
        <primitive object={bundle.homesInst} />
        <primitive object={bundle.homesRoofInst} />
      </group>

      {/* 10 School Block + Courtyard Sports Court */}
      <group name="10_school_block">
        <M
          geometry={GEO.schoolPad}
          material={mats.concretePad}
          name="school_pad"
          pos={[ASSET_POS.school[0], 0.12, ASSET_POS.school[2]]}
        />
        <M
          geometry={GEO.schoolCyanTrim}
          material={mats.cyanPadTrim}
          name="school_cyan_trim"
          pos={ASSET_POS.school}
        />
        <M
          geometry={GEO.schoolBuilding}
          material={mats.schoolBuilding}
          name="school_building"
          pos={ASSET_POS.school}
        />
        <M
          geometry={GEO.schoolTrim}
          material={mats.schoolTrim}
          name="school_building_roof"
          pos={ASSET_POS.school}
        />
        <M
          geometry={GEO.schoolWindows}
          material={mats.schoolWindows}
          name="school_windows"
          pos={ASSET_POS.school}
          meshRef={(m) => (refs.current.schoolWindows = m ?? null)}
        />
        <M
          geometry={GEO.schoolTrees}
          material={mats.schoolTrees}
          name="school_trees"
          pos={ASSET_POS.school}
        />
        <M
          geometry={GEO.schoolClock}
          material={mats.schoolClock}
          name="school_clock_face"
          pos={[ASSET_POS.school[0], 3.74, ASSET_POS.school[2] + 1.35]}
        />
        <M
          geometry={GEO.schoolSportsCourt}
          material={mats.sportsCourt}
          name="school_sports_court"
          pos={[ASSET_POS.school[0], 0.06, ASSET_POS.school[2] + 5.2]}
        />
        <M
          geometry={GEO.schoolSportsLines}
          material={mats.roadMarkings}
          name="school_sports_lines"
          pos={[ASSET_POS.school[0], 0.08, ASSET_POS.school[2] + 5.2]}
        />
      </group>

      {/* 11 Cold Storage */}
      <group name="11_cold_storage">
        <M
          geometry={GEO.coldStoragePad}
          material={mats.concretePad}
          name="cold_storage_pad"
          pos={[ASSET_POS.coldStorage[0], 0.12, ASSET_POS.coldStorage[2]]}
        />
        <M
          geometry={GEO.coldStorageCyanTrim}
          material={mats.cyanPadTrim}
          name="cold_storage_cyan_trim"
          pos={ASSET_POS.coldStorage}
        />
        <M
          geometry={GEO.warehouseBody}
          material={mats.warehouseBody}
          name="warehouse_body"
          pos={ASSET_POS.coldStorage}
        />
        <M
          geometry={GEO.warehouseRoof}
          material={mats.warehouseRoof}
          name="warehouse_roof"
          pos={[ASSET_POS.coldStorage[0], 3.38, ASSET_POS.coldStorage[2] - 0.75]}
        />
        <M
          geometry={GEO.warehouseTrim}
          material={mats.warehouseTrim}
          name="warehouse_trim"
          pos={ASSET_POS.coldStorage}
        />
        <M
          geometry={GEO.warehouseWindows}
          material={mats.warehouseWindows}
          name="warehouse_windows"
          pos={ASSET_POS.coldStorage}
          meshRef={(m) => (refs.current.warehouseWindows = m ?? null)}
        />
        <M
          geometry={GEO.loadingTrucks}
          material={mats.loadingTrucks}
          name="loading_trucks"
          pos={ASSET_POS.coldStorage}
        />
        <M
          geometry={GEO.coldStorageBeacon}
          material={mats.coldStorageBeacon}
          name="cold_storage_beacon"
          pos={[ASSET_POS.coldStorage[0] - 2.4, 3.22, ASSET_POS.coldStorage[2] + 1.45]}
          meshRef={(m) => (refs.current.coldStorageBeacon = m ?? null)}
        />
        <M
          geometry={GEO.fanRotorCross}
          material={mats.evCarTrim}
          name="cold_storage_fan_0"
          pos={[ASSET_POS.coldStorage[0] + 1.05, 3.97, ASSET_POS.coldStorage[2] - 0.75]}
          meshRef={(m) => (condenserFansRef.current[0] = m ?? null)}
        />
        <M
          geometry={GEO.fanRotorCross}
          material={mats.evCarTrim}
          name="cold_storage_fan_1"
          pos={[ASSET_POS.coldStorage[0] + 1.65, 3.97, ASSET_POS.coldStorage[2] - 0.75]}
          meshRef={(m) => (condenserFansRef.current[1] = m ?? null)}
        />
      </group>

      {/* 12 EV Charging Hub — InstancedMesh for 6 EV bays */}
      <group name="12_ev_charging_hub">
        <M
          geometry={GEO.evPad}
          material={mats.concretePad}
          name="ev_hub_pad"
          pos={[ASSET_POS.evHub[0], 0.11, ASSET_POS.evHub[2]]}
        />
        <M
          geometry={GEO.evCyanTrim}
          material={mats.cyanPadTrim}
          name="ev_hub_cyan_trim"
          pos={ASSET_POS.evHub}
        />
        <M
          geometry={GEO.evCanopy}
          material={mats.evCanopy}
          name="ev_canopy"
          pos={ASSET_POS.evHub}
        />
        <M
          geometry={GEO.evCanopyGlow}
          material={mats.cyanPadTrim}
          name="ev_canopy_glow"
          pos={ASSET_POS.evHub}
        />
        <M
          geometry={GEO.evCanopyColumns}
          material={mats.evPedestal}
          name="ev_canopy_columns"
          pos={ASSET_POS.evHub}
        />
        <M
          geometry={GEO.evParkedCars}
          material={mats.evCars}
          name="ev_parked_vehicles"
          pos={ASSET_POS.evHub}
        />
        <M
          geometry={GEO.evCarTrim}
          material={mats.evCarTrim}
          name="ev_car_trim"
          pos={ASSET_POS.evHub}
        />
        <primitive object={bundle.evBaysInst} />
        <primitive object={bundle.evPedestalsInst} />
        <primitive object={bundle.evStallBarsInst} />
      </group>

      {/* 13 Water Pump House */}
      <group name="13_water_pump_house">
        <M
          geometry={GEO.intakeWeir}
          material={mats.intakeWeir}
          name="intake_weir"
          pos={ASSET_POS.pumpWeir}
        />
        <M
          geometry={GEO.pumpPad}
          material={mats.concretePad}
          name="pump_house_pad"
          pos={[ASSET_POS.pumpHouse[0], 0.11, ASSET_POS.pumpHouse[2]]}
        />
        <M
          geometry={GEO.pumpHouseBody}
          material={mats.pumpHouseBody}
          name="pump_house_body"
          pos={ASSET_POS.pumpHouse}
        />
        <M
          geometry={GEO.pumpSuctionPipes}
          material={mats.pumpHouseRoof}
          name="pump_suction_pipes"
          pos={ASSET_POS.pumpHouse}
        />
        <M
          geometry={GEO.pumpHouseRoof}
          material={mats.pumpHouseRoof}
          name="pump_house_roof"
          pos={[ASSET_POS.pumpHouse[0], 2.66, ASSET_POS.pumpHouse[2] - 0.2]}
        />
        <M
          geometry={GEO.pumpGlow}
          material={mats.pumpGlow}
          name="pump_status_glow"
          pos={[ASSET_POS.pumpHouse[0] + 1.35, 1.75, ASSET_POS.pumpHouse[2] + 1.2]}
          meshRef={(m) => (refs.current.pumpGlow = m ?? null)}
        />
        {[0, 1].map((idx) => (
          <M
            key={idx}
            geometry={GEO.intakeWakeRing}
            material={idx === 0 ? mats.intakeWake0 : mats.intakeWake1}
            name={`pump_intake_wake_${idx}`}
            pos={[ASSET_POS.pumpWeir[0] - 1.35, -0.19, ASSET_POS.pumpWeir[2]]}
            rot={[-Math.PI / 2, 0, 0]}
            meshRef={(m) => (pumpWakeRefs.current[idx] = m ?? null)}
          />
        ))}
      </group>

      {/* 14 Elevated Tank, Overhead Power Lines, Trench Busbars & Live Water Conduits */}
      <group name="14_elevated_tank_and_conduits">
        <M
          geometry={GEO.tankPad}
          material={mats.concretePad}
          name="tank_pad"
          pos={[ASSET_POS.tank[0], 0.11, ASSET_POS.tank[2]]}
        />
        <M
          geometry={GEO.tankCyanTrim}
          material={mats.cyanPadTrim}
          name="tank_cyan_trim"
          pos={ASSET_POS.tank}
        />
        <M
          geometry={GEO.tankLatticeLegs}
          material={mats.tankLatticeLegs}
          name="tank_lattice_legs"
          pos={ASSET_POS.tank}
        />
        <M
          geometry={GEO.tankWaterFill}
          material={mats.tankWaterFill}
          name="tank_water_fill"
          pos={[ASSET_POS.tank[0], 4.2, ASSET_POS.tank[2]]}
          meshRef={(m) => (refs.current.tankFill = m ?? null)}
        />
        <M
          geometry={GEO.tankShell}
          material={mats.tankShell}
          name="tank_shell"
          pos={[ASSET_POS.tank[0], 4.2, ASSET_POS.tank[2]]}
          meshRef={(m) => (refs.current.tankShell = m ?? null)}
        />
        <M
          geometry={GEO.tankMinRing}
          material={mats.tankMinRing}
          name="tank_min_guardrail_datum"
          pos={[ASSET_POS.tank[0], 3.44, ASSET_POS.tank[2]]}
          rot={[Math.PI / 2, 0, 0]}
          meshRef={(m) => (tankMinRingRef.current = m ?? null)}
        />
        {liveMode && (
          <group name="moving_town_traffic">
            <primitive object={bundle.trafficInst} />
            <primitive object={bundle.trafficHeadInst} />
            <primitive object={bundle.trafficTailInst} />
          </group>
        )}
        <M
          geometry={GEO.powerTubes}
          material={mats.powerTubes}
          name="power_tubes"
          meshRef={(m) => (refs.current.powerTubes = m ?? null)}
        />
        <M
          geometry={GEO.powerPoles}
          material={mats.powerPoles}
          name="power_overhead_poles"
        />
        <M
          geometry={GEO.powerPoleInsulators}
          material={mats.porcelainInsulators}
          name="power_pole_insulators"
        />
        <M
          geometry={GEO.powerCatenary}
          material={mats.powerCatenary}
          name="power_catenary_lines"
        />
        <instancedMesh
          ref={powerPulsesRef}
          name="power_flow_pulses"
          args={[powerPulseGeo, mats.powerPulse, 25]}
        />
        <WaterConduits
          state={state}
          liveMode={liveMode}
          stateRef={stateRef}
          pipeMeshRef={(m) => (refs.current.waterPipes = m ?? null)}
        />
      </group>

      {/* 5 Hovering Interactive Holographic AI Agents */}
      <AgentNodes liveMode={liveMode} state={state} />
    </>
  );
}