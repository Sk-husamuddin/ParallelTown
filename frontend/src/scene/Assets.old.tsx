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
} from "@/scene/drivers";
import { useAppStore } from "@/state/store";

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

function createStylizedTree(scale = 1): THREE.BufferGeometry {
  const parts = [
    transformed(
      new THREE.CylinderGeometry(0.08 * scale, 0.12 * scale, 0.75 * scale, 8),
      [0, 0.375 * scale, 0],
    ),
    transformed(
      new THREE.IcosahedronGeometry(0.52 * scale, 1),
      [0, 1.02 * scale, 0],
    ),
    transformed(
      new THREE.IcosahedronGeometry(0.36 * scale, 1),
      [0.24 * scale, 0.85 * scale, 0.16 * scale],
    ),
  ];
  const merged = mergeGeometries(parts);
  parts.forEach((p) => p.dispose());
  return merged;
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

  // 1. Concrete plinth slab texture with expansion joints & subtle surface grain
  const concCanvas = makeCanvas(256, 256);
  const cCtx = concCanvas.getContext("2d")!;
  cCtx.fillStyle = "#B8C2CC";
  cCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 1800; i++) {
    const v = 170 + ((i * 37) % 35);
    cCtx.fillStyle = `rgba(${v},${v + 4},${v + 8},0.22)`;
    cCtx.fillRect((i * 73) % 256, (i * 139) % 256, 2, 2);
  }
  cCtx.strokeStyle = "rgba(71, 85, 105, 0.35)";
  cCtx.lineWidth = 2;
  cCtx.strokeRect(2, 2, 252, 252);
  cCtx.beginPath();
  cCtx.moveTo(128, 0);
  cCtx.lineTo(128, 256);
  cCtx.moveTo(0, 128);
  cCtx.lineTo(256, 128);
  cCtx.stroke();
  const concrete = new THREE.CanvasTexture(concCanvas);
  concrete.wrapS = concrete.wrapT = THREE.RepeatWrapping;
  concrete.repeat.set(2, 2);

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

  return {
    concrete,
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
  // 01 Terrain Slab (01_terrain_slab.jpg) — stratified diorama + river + roads + trees
  const terrainTop = mergeGeometries([
    // West grassy bank: x = -20.0 to -17.5
    transformed(createChamferedBox(2.5, 0.55, 40, 0.08, 2), [-18.75, -0.275, 0]),
    // East build plateau: x = -11.5 to +20.0
    transformed(createChamferedBox(31.5, 0.55, 40, 0.08, 2), [4.25, -0.275, 0]),
  ]);

  const terrainTopsoil = transformed(
    createChamferedBox(40.0, 0.9, 40.0, 0.08, 2),
    [0, -1.0, 0],
  );
  const terrainBedrock = transformed(
    createChamferedBox(39.7, 0.95, 39.7, 0.1, 2),
    [0, -1.925, 0],
  );

  const riverWater = new THREE.PlaneGeometry(5.8, 40, 16, 48);
  const riverBed = new THREE.BoxGeometry(6.0, 0.16, 40.0);
  const riverBanks = mergeGeometries([
    transformed(createChamferedBox(0.45, 0.54, 40.0, 0.05, 2), [-17.5, -0.22, 0]),
    transformed(createChamferedBox(0.45, 0.54, 40.0, 0.05, 2), [-11.5, -0.22, 0]),
  ]);

  const roadSurface = mergeGeometries([
    transformed(
      new THREE.PlaneGeometry(31.2, 3.2),
      [4.25, 0, 0.5],
      [-Math.PI / 2, 0, 0],
    ),
    transformed(
      new THREE.PlaneGeometry(2.9, 27.5),
      [3.2, -0.002, 0.5],
      [-Math.PI / 2, 0, 0],
    ),
  ]);

  const markParts: THREE.BufferGeometry[] = [];
  for (let x = -9.5; x <= 18.5; x += 2.2) {
    if (Math.abs(x - 3.2) < 2.2) continue;
    markParts.push(
      transformed(
        new THREE.PlaneGeometry(1.05, 0.14),
        [x, 0, 0.5],
        [-Math.PI / 2, 0, 0],
      ),
    );
  }
  for (let z = -12; z <= 13; z += 2.2) {
    if (Math.abs(z - 0.5) < 2.2) continue;
    markParts.push(
      transformed(
        new THREE.PlaneGeometry(0.14, 1.05),
        [3.2, 0, z],
        [-Math.PI / 2, 0, 0],
      ),
    );
  }
  // Zebra crosswalk stripes around [3.2, 0, 0.5] intersection
  for (let s = -1.1; s <= 1.1; s += 0.44) {
    markParts.push(
      transformed(
        new THREE.PlaneGeometry(0.22, 0.85),
        [1.15, 0, 0.5 + s],
        [-Math.PI / 2, 0, 0],
      ),
    );
    markParts.push(
      transformed(
        new THREE.PlaneGeometry(0.22, 0.85),
        [5.25, 0, 0.5 + s],
        [-Math.PI / 2, 0, 0],
      ),
    );
    markParts.push(
      transformed(
        new THREE.PlaneGeometry(0.85, 0.22),
        [3.2 + s, 0, -1.55],
        [-Math.PI / 2, 0, 0],
      ),
    );
    markParts.push(
      transformed(
        new THREE.PlaneGeometry(0.85, 0.22),
        [3.2 + s, 0, 2.55],
        [-Math.PI / 2, 0, 0],
      ),
    );
  }
  const roadMarkings = mergeGeometries(markParts);
  markParts.forEach((p) => p.dispose());

  // Stylized verge trees along west riverbank & east perimeter (clear of all pads)
  const treePlacements: [number, number, number][] = [
    [-18.8, -15.5, 1.15],
    [-18.6, -7.5, 0.95],
    [-18.9, 1.5, 1.1],
    [-18.7, 9.5, 1.0],
    [-18.8, 16.5, 0.9],
    [-10.6, -2.2, 0.9],
    [18.2, -5.5, 1.05],
    [18.4, 2.8, 1.1],
    [18.0, 14.5, 0.95],
  ];
  const treeParts = treePlacements.map(([tx, tz, sc]) =>
    transformed(createStylizedTree(sc), [tx, 0, tz]),
  );
  const terrainTrees = mergeGeometries(treeParts);
  treeParts.forEach((p) => p.dispose());

  // 02 Substation Yard (02_substation_yard.jpg) — 7.0 x 7.0 at [-6.5, 0, -9.0]
  const substationPad = createChamferedBox(7.0, 0.24, 7.0, 0.05, 2);
  const substationCyanTrim = createCyanPadBorder(7.0, 7.0, 0.25);

  const fenceParts: THREE.BufferGeometry[] = [];
  const fHalf = 3.32;
  const fH = 1.25;
  for (let i = -3; i <= 3; i++) {
    const p = i * 1.106;
    const coords: [number, number, number, number][] = [
      [p, -fHalf, 0, -0.18],
      [p, fHalf, 0, 0.18],
      [-fHalf, p, -0.18, 0],
      [fHalf, p, 0.18, 0],
    ];
    for (const [fx, fz, ox, oz] of coords) {
      fenceParts.push(
        transformed(new THREE.CylinderGeometry(0.04, 0.045, fH, 8), [fx, fH / 2, fz]),
      );
      // Angled security outrigger at top of fence post
      fenceParts.push(
        createStrut(
          new THREE.Vector3(fx, fH, fz),
          new THREE.Vector3(fx + ox, fH + 0.24, fz + oz),
          0.025,
          6,
        ),
      );
    }
  }
  for (const ry of [0.35, 0.85, fH, fH + 0.22]) {
    fenceParts.push(
      transformed(
        new THREE.CylinderGeometry(0.02, 0.02, fHalf * 2, 8),
        [0, ry, -fHalf],
        [0, 0, Math.PI / 2],
      ),
    );
    fenceParts.push(
      transformed(
        new THREE.CylinderGeometry(0.02, 0.02, fHalf * 2, 8),
        [0, ry, fHalf],
        [0, 0, Math.PI / 2],
      ),
    );
    fenceParts.push(
      transformed(
        new THREE.CylinderGeometry(0.02, 0.02, fHalf * 2, 8),
        [-fHalf, ry, 0],
        [Math.PI / 2, 0, 0],
      ),
    );
    fenceParts.push(
      transformed(
        new THREE.CylinderGeometry(0.02, 0.02, fHalf * 2, 8),
        [fHalf, ry, 0],
        [Math.PI / 2, 0, 0],
      ),
    );
  }
  const perimeterFence = mergeGeometries(fenceParts);
  fenceParts.forEach((p) => p.dispose());

  const gantryParts: THREE.BufferGeometry[] = [];
  const subInsulator = createPorcelainBushing(0.5, 0.065, 4);
  // Tall rear gantry towers with lightning spires + cross-truss
  for (const gx of [-2.35, 2.35]) {
    gantryParts.push(
      transformed(createLatticeTower(0.58, 0.36, 3.6, 4, 0.045), [gx, 0, -2.2]),
    );
    gantryParts.push(
      transformed(new THREE.CylinderGeometry(0.015, 0.035, 0.75, 8), [gx, 3.95, -2.2]),
    );
  }
  gantryParts.push(
    transformed(createChamferedBox(5.2, 0.2, 0.28, 0.03, 2), [0, 3.45, -2.2]),
  );
  // 3 hanging insulator strings + sagging jumper lines + breaker pedestals + front control boxes
  for (const ix of [-1.45, 0, 1.45]) {
    gantryParts.push(transformed(subInsulator, [ix, 2.88, -2.2]));
    const sag = new THREE.CatmullRomCurve3([
      new THREE.Vector3(ix, 2.88, -2.2),
      new THREE.Vector3(ix, 2.35, -1.65),
      new THREE.Vector3(ix, 2.55, -1.1),
    ]);
    gantryParts.push(new THREE.TubeGeometry(sag, 16, 0.022, 6, false));
    gantryParts.push(
      transformed(createChamferedBox(0.36, 1.45, 0.36, 0.03, 2), [ix, 0.725, -1.1]),
    );
    gantryParts.push(transformed(subInsulator, [ix, 1.45, -1.1]));
    gantryParts.push(
      transformed(
        new THREE.CylinderGeometry(0.03, 0.03, 3.2, 8),
        [ix, 2.02, 0.35],
        [Math.PI / 2, 0, 0],
      ),
    );
  }
  // Front control cabinets
  gantryParts.push(
    transformed(createChamferedBox(0.75, 1.15, 0.55, 0.04, 2), [-1.65, 0.575, 2.35]),
  );
  gantryParts.push(
    transformed(createChamferedBox(0.75, 1.15, 0.55, 0.04, 2), [1.65, 0.575, 2.35]),
  );
  subInsulator.dispose();
  const gantryBusbars = mergeGeometries(gantryParts);
  gantryParts.forEach((p) => p.dispose());

  // 03 Transformer 1MVA (03_transformer_1mva.jpg) — 2.8 x 2.4 inside substation yard
  const bushingBase = createPorcelainBushing(0.58, 0.078, 5);
  const txParts: THREE.BufferGeometry[] = [
    // Plinth base + I-beam skids
    transformed(createChamferedBox(2.8, 0.16, 2.4, 0.04, 2), [0, 0.08, 0]),
    transformed(createChamferedBox(2.1, 0.14, 0.18, 0.02, 2), [0, 0.23, -0.65]),
    transformed(createChamferedBox(2.1, 0.14, 0.18, 0.02, 2), [0, 0.23, 0.65]),
    // Main heavy bolted steel tank (recessed slightly on Z so radiator banks flank the glowing core)
    transformed(createChamferedBox(2.25, 1.68, 1.38, 0.06, 3), [0, 1.14, 0]),
    // Vertical structural ribs on sides
    transformed(createChamferedBox(2.38, 1.62, 0.14, 0.02, 2), [0, 1.14, -0.42]),
    transformed(createChamferedBox(2.38, 1.62, 0.14, 0.02, 2), [0, 1.14, 0.42]),
    // Bolted top cover flange
    transformed(createChamferedBox(2.45, 0.12, 1.75, 0.03, 2), [0, 2.02, 0]),
    // Overhead cylindrical conservator drum + end caps + support brackets
    transformed(
      new THREE.CylinderGeometry(0.3, 0.3, 1.72, 24, 1),
      [0, 2.52, -0.48],
      [0, 0, Math.PI / 2],
    ),
    transformed(new THREE.SphereGeometry(0.3, 16, 12), [-0.86, 2.52, -0.48]),
    transformed(new THREE.SphereGeometry(0.3, 16, 12), [0.86, 2.52, -0.48]),
    transformed(new THREE.CylinderGeometry(0.045, 0.045, 0.45, 10), [-0.55, 2.25, -0.48]),
    transformed(new THREE.CylinderGeometry(0.045, 0.045, 0.45, 10), [0.55, 2.25, -0.48]),
    // Horizontal cross-header pipe in front of bushings
    transformed(
      new THREE.CylinderGeometry(0.055, 0.055, 1.45, 12),
      [0, 2.2, 0.02],
      [0, 0, Math.PI / 2],
    ),
  ];
  for (const bx of [-0.62, 0, 0.62]) {
    txParts.push(transformed(bushingBase, [bx, 2.08, 0.34], [0.12, 0, 0]));
    txParts.push(
      transformed(bushingBase, [bx, 2.08, -0.14], [-0.1, 0, 0], [0.75, 0.75, 0.75]),
    );
  }
  bushingBase.dispose();
  const transformerBody = mergeGeometries(txParts);
  txParts.forEach((p) => p.dispose());

  // 3 distinct radiator fin banks on front (+Z) and back (-Z), matching 03_transformer_1mva.jpg
  const finParts: THREE.BufferGeometry[] = [];
  for (const bankX of [-0.68, 0, 0.68]) {
    for (const sideZ of [-1, 1]) {
      // 6 thin vertical cooling plates per bank
      for (let p = -2.5; p <= 2.5; p += 1) {
        finParts.push(
          transformed(
            new THREE.BoxGeometry(0.035, 1.38, 0.34),
            [bankX + p * 0.085, 1.14, sideZ * 0.92],
          ),
        );
      }
      // Top & bottom circular collector headers
      finParts.push(
        transformed(
          new THREE.CylinderGeometry(0.085, 0.085, 0.5, 12),
          [bankX, 1.76, sideZ * 0.92],
          [0, 0, Math.PI / 2],
        ),
      );
      finParts.push(
        transformed(
          new THREE.CylinderGeometry(0.085, 0.085, 0.5, 12),
          [bankX, 0.52, sideZ * 0.92],
          [0, 0, Math.PI / 2],
        ),
      );
    }
  }
  const radiatorFins = mergeGeometries(finParts);
  finParts.forEach((p) => p.dispose());

  // Glowing thermal core nestled right behind the 3 front/rear radiator fin banks
  const windingGlow = mergeGeometries([
    transformed(createChamferedBox(1.95, 1.24, 0.12, 0.02, 2), [0, 1.14, 0.72]),
    transformed(createChamferedBox(1.95, 1.24, 0.12, 0.02, 2), [0, 1.14, -0.72]),
  ]);

  const warningRing = new THREE.TorusGeometry(1.72, 0.065, 16, 64);

  // 04 Utility Tie (04_utility_tie.jpg) — 5.0 x 4.0 at [-7.5, 0, -15.5]
  const utilityPad = mergeGeometries([
    transformed(createChamferedBox(5.0, 0.22, 4.0, 0.05, 2), [0, 0.11, 0]),
  ]);
  const utilityCyanTrim = createCyanPadBorder(5.0, 4.0, 0.23);

  const pylonParts: THREE.BufferGeometry[] = [];
  const discInsulator = createPorcelainBushing(0.45, 0.065, 4);
  for (const px of [-1.45, 1.45]) {
    // Tapered lattice tower with spire
    pylonParts.push(
      transformed(createLatticeTower(1.12, 0.36, 4.4, 5, 0.05), [px, 0.22, -0.45]),
    );
    pylonParts.push(
      transformed(new THREE.CylinderGeometry(0.015, 0.04, 0.65, 8), [px, 4.9, -0.45]),
    );
    // 3 tiers of horizontal cross-arms
    pylonParts.push(
      transformed(createChamferedBox(2.2, 0.12, 0.18, 0.02, 2), [px, 3.15, -0.45]),
    );
    pylonParts.push(
      transformed(createChamferedBox(1.85, 0.12, 0.18, 0.02, 2), [px, 3.75, -0.45]),
    );
    pylonParts.push(
      transformed(createChamferedBox(1.45, 0.1, 0.16, 0.02, 2), [px, 4.3, -0.45]),
    );
    for (const cx of [-0.95, 0.95]) {
      pylonParts.push(transformed(discInsulator, [px + cx, 2.7, -0.45]));
    }
  }
  // Catenary jumpers from pylons down to step-down switchgear unit at [0, 0.22, 0.95]
  for (const [startX, endX] of [
    [-2.4, -0.55],
    [-0.5, 0.0],
    [0.5, 0.0],
    [2.4, 0.55],
  ]) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(startX, 2.7, -0.45),
      new THREE.Vector3((startX + endX) * 0.5, 1.95, 0.25),
      new THREE.Vector3(endX, 1.65, 0.95),
    ]);
    pylonParts.push(new THREE.TubeGeometry(curve, 18, 0.022, 6, false));
  }
  // Ground-mounted step-down switchgear / transformer unit with 6 bushings & radiator fins
  pylonParts.push(
    transformed(createChamferedBox(1.65, 1.05, 1.05, 0.04, 2), [0, 0.74, 0.95]),
  );
  for (const bx of [-0.52, 0, 0.52]) {
    pylonParts.push(transformed(discInsulator, [bx, 1.26, 0.78]));
    pylonParts.push(transformed(discInsulator, [bx, 1.26, 1.12]));
  }
  for (let f = -0.35; f <= 0.35; f += 0.14) {
    pylonParts.push(
      transformed(new THREE.BoxGeometry(0.18, 0.72, 0.03), [-0.9, 0.74, 0.95 + f]),
    );
  }
  discInsulator.dispose();
  const transmissionPylons = mergeGeometries(pylonParts);
  pylonParts.forEach((p) => p.dispose());

  const utilityBreaker = mergeGeometries([
    transformed(new THREE.CylinderGeometry(0.18, 0.2, 0.22, 16), [0, 0.11, 0]),
    transformed(new THREE.SphereGeometry(0.18, 16, 12), [0, 0.22, 0]),
  ]);

  // 05 Solar Array (05_solar_array.jpg) — 11.0 x 6.5 at [4.0, 0, -14.5]
  const solarPad = createChamferedBox(11.0, 0.22, 6.5, 0.05, 2);
  const solarCyanTrim = createCyanPadBorder(11.0, 6.5, 0.23);

  const frameParts: THREE.BufferGeometry[] = [];
  const panelParts: THREE.BufferGeometry[] = [];
  const tilt = -Math.PI / 6;

  for (let row = 0; row < 2; row++) {
    const rz = -1.6 + row * 3.2;
    for (let col = 0; col < 4; col++) {
      const cx = -3.9 + col * 2.6;
      // Front & rear support posts + diagonal brace
      for (const sx of [-0.85, 0.85]) {
        frameParts.push(
          transformed(
            new THREE.CylinderGeometry(0.05, 0.06, 0.65, 10),
            [cx + sx, 0.54, rz + 0.65],
          ),
        );
        frameParts.push(
          transformed(
            new THREE.CylinderGeometry(0.05, 0.06, 1.38, 10),
            [cx + sx, 0.9, rz - 0.65],
          ),
        );
        frameParts.push(
          createStrut(
            new THREE.Vector3(cx + sx, 0.5, rz + 0.65),
            new THREE.Vector3(cx + sx, 1.25, rz - 0.65),
            0.035,
            8,
          ),
        );
      }
      // Aluminum rack backing frame
      frameParts.push(
        transformed(
          createChamferedBox(2.38, 0.08, 2.48, 0.02, 2),
          [cx, 1.18, rz],
          [tilt, 0, 0],
        ),
      );
      // Textured silicon PV surface
      const localTop = new THREE.Vector3(0, 0.055, 0).applyAxisAngle(
        new THREE.Vector3(1, 0, 0),
        tilt,
      );
      panelParts.push(
        transformed(
          new THREE.BoxGeometry(2.3, 0.03, 2.4),
          [cx + localTop.x, 1.18 + localTop.y, rz + localTop.z],
          [tilt, 0, 0],
        ),
      );
    }
  }
  // Central combiner / inverter housing & conduit runs
  frameParts.push(
    transformed(createChamferedBox(1.15, 0.72, 0.65, 0.04, 2), [0, 0.58, 0]),
  );
  const solarFrames = mergeGeometries(frameParts);
  const pvPanels = mergeGeometries(panelParts);
  frameParts.forEach((p) => p.dispose());
  panelParts.forEach((p) => p.dispose());

  const solarCombinerGlow = createChamferedBox(0.75, 0.44, 0.06, 0.015, 2);

  // 06 Battery BESS (06_battery_bess.jpg) — 6.5 x 4.5 at [1.5, 0, -8.5]
  const bessPad = createChamferedBox(6.6, 0.22, 4.6, 0.05, 2);
  const bessCyanTrim = createCyanPadBorder(6.6, 4.6, 0.23);

  const bessParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(1.85, 2.25, 3.6, 0.06, 2), [0, 1.345, 0]),
    transformed(createChamferedBox(1.96, 0.14, 3.7, 0.03, 2), [0, 0.29, 0]),
    // Rooftop HVAC chiller box + circular fan shroud
    transformed(createChamferedBox(1.25, 0.38, 1.35, 0.04, 2), [0, 2.65, -0.65]),
    transformed(new THREE.CylinderGeometry(0.36, 0.38, 0.1, 20), [0, 2.86, -0.65]),
  ];
  for (let r = -4; r <= 4; r++) {
    bessParts.push(
      transformed(createChamferedBox(1.92, 1.75, 0.08, 0.015, 2), [0, 1.37, r * 0.34]),
    );
  }
  const bessContainer = mergeGeometries(bessParts);
  bessParts.forEach((p) => p.dispose());

  const bessVents = mergeGeometries([
    transformed(createChamferedBox(1.2, 0.55, 0.08, 0.02, 2), [0, 1.87, 1.81]),
    transformed(createChamferedBox(1.2, 0.55, 0.08, 0.02, 2), [0, 0.97, 1.81]),
    // Fan hub ring on rooftop HVAC
    transformed(new THREE.CylinderGeometry(0.28, 0.28, 0.12, 16), [0, 2.87, -0.65]),
  ]);

  // Vertical SOC indicator bars on each container's front door + main contract SOC bar
  const bessDoorLed = createChamferedBox(0.18, 0.72, 0.06, 0.015, 2);
  const bessSocBar = createChamferedBox(0.48, 2.9, 0.3, 0.05, 2);
  const bessSocHousing = createChamferedBox(0.66, 3.05, 0.46, 0.06, 2);

  // 07 Hospital Tier 1 (07_hospital_tier1.jpg) — 8.0 x 7.0 at [-6.0, 0, 3.5]
  const hospitalPad = createChamferedBox(8.0, 0.24, 7.0, 0.05, 2);
  const hospitalCyanTrim = createCyanPadBorder(8.0, 7.0, 0.25);

  const hospParts: THREE.BufferGeometry[] = [
    // 3-story main central/right wing
    transformed(createChamferedBox(5.4, 3.65, 4.4, 0.08, 2), [0.85, 2.065, -0.75]),
    // 2-story stepped left wing
    transformed(createChamferedBox(2.6, 2.55, 4.1, 0.07, 2), [-2.65, 1.515, -0.55]),
    // 1-story front-left wing
    transformed(createChamferedBox(3.4, 1.45, 2.2, 0.06, 2), [-1.65, 0.965, 2.05]),
    // Front-right ambulance canopy portico + 2 square pillars
    transformed(createChamferedBox(2.5, 0.18, 1.85, 0.04, 2), [1.75, 1.55, 2.15]),
    transformed(createChamferedBox(0.22, 1.32, 0.22, 0.02, 2), [0.75, 0.9, 2.85]),
    transformed(createChamferedBox(0.22, 1.32, 0.22, 0.02, 2), [2.75, 0.9, 2.85]),
    // Penthouse stair bulkhead behind helipad
    transformed(createChamferedBox(1.65, 0.65, 1.25, 0.04, 2), [0.85, 4.2, 0.65]),
    // Left-wing rooftop HVAC units
    transformed(createChamferedBox(0.75, 0.35, 0.75, 0.03, 2), [-2.95, 2.95, -1.2]),
    transformed(createChamferedBox(0.75, 0.35, 0.75, 0.03, 2), [-2.1, 2.95, -1.2]),
  ];
  const hospitalBuilding = mergeGeometries(hospParts);
  hospParts.forEach((p) => p.dispose());

  // Bold 3D Red Cross on front facade
  const hospitalCross = mergeGeometries([
    transformed(createChamferedBox(0.95, 0.32, 0.14, 0.02, 2), [0.85, 3.1, 1.48]),
    transformed(createChamferedBox(0.32, 0.95, 0.14, 0.02, 2), [0.85, 3.1, 1.48]),
  ]);

  // Raised circular/square rooftop helipad with textured 'H'
  const helipadPad = new THREE.CylinderGeometry(1.48, 1.56, 0.22, 32);

  // Rear-right lattice telecom tower with sector antennas & microwave dishes
  const telecomParts: THREE.BufferGeometry[] = [
    createLatticeTower(0.85, 0.34, 3.3, 4, 0.045),
    transformed(
      new THREE.CylinderGeometry(0.12, 0.12, 0.75, 12),
      [0.34, 2.75, 0],
    ),
    transformed(
      new THREE.CylinderGeometry(0.12, 0.12, 0.75, 12),
      [-0.34, 2.75, 0],
    ),
    transformed(
      new THREE.SphereGeometry(0.32, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.45),
      [0.36, 2.15, 0.15],
      [0, 0, -Math.PI / 2],
    ),
    transformed(
      new THREE.CylinderGeometry(0.025, 0.045, 0.95, 10),
      [0, 3.75, 0],
    ),
  ];
  const telecomTower = mergeGeometries(telecomParts);
  telecomParts.forEach((p) => p.dispose());

  // 08 Dedicated Generator (08_dedicated_generator.jpg) — 3.2 x 2.2 at [0.2, 0, 5.2]
  const generatorPad = createChamferedBox(3.4, 0.22, 2.4, 0.05, 2);
  const generatorCyanTrim = createCyanPadBorder(3.4, 2.4, 0.23);

  const genParts: THREE.BufferGeometry[] = [
    // Acoustic enclosure body
    transformed(createChamferedBox(2.9, 1.65, 1.85, 0.06, 2), [0, 1.24, 0]),
    // Control door & recessed side panel frames
    transformed(createChamferedBox(0.95, 1.25, 0.08, 0.02, 2), [0.55, 1.15, 0.94]),
    transformed(createChamferedBox(0.65, 0.95, 0.08, 0.02, 2), [-0.55, 1.15, 0.94]),
    // Rooftop cylindrical exhaust silencer muffler + curved intake/tailpipes
    transformed(
      new THREE.CylinderGeometry(0.22, 0.22, 1.25, 20),
      [-0.25, 2.34, -0.25],
      [0, 0, Math.PI / 2],
    ),
    transformed(new THREE.CylinderGeometry(0.08, 0.08, 0.35, 10), [0.25, 2.15, -0.25]),
    transformed(new THREE.CylinderGeometry(0.08, 0.08, 0.45, 10), [-0.95, 2.48, -0.25]),
    // Vertical beacon mast pole at rear-right
    transformed(new THREE.CylinderGeometry(0.035, 0.04, 0.95, 10), [1.15, 2.52, -0.62]),
  ];
  const generatorHousing = mergeGeometries(genParts);
  genParts.forEach((p) => p.dispose());

  // Heavy I-beam skid base + slatted end radiator louver grille
  const skidParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(3.15, 0.22, 2.0, 0.03, 2), [0, 0.33, 0]),
  ];
  for (let ly = 0.65; ly <= 1.75; ly += 0.14) {
    skidParts.push(
      transformed(new THREE.BoxGeometry(0.08, 0.06, 1.45), [-1.46, ly, 0]),
    );
  }
  const generatorSkid = mergeGeometries(skidParts);
  skidParts.forEach((p) => p.dispose());

  const generatorBeacon = mergeGeometries([
    transformed(new THREE.CylinderGeometry(0.14, 0.16, 0.22, 16), [0, 0.11, 0]),
    transformed(new THREE.SphereGeometry(0.14, 16, 12), [0, 0.22, 0]),
  ]);

  // 09 Homes Block (09_homes_block.jpg) — 12.0 x 10.0 centered at [9.5, 0, 6.0]
  const homesPad = createChamferedBox(11.6, 0.22, 8.8, 0.05, 2);
  const homesCyanTrim = createCyanPadBorder(11.6, 8.8, 0.23);
  const homesLawn = createChamferedBox(10.6, 0.06, 7.8, 0.02, 2);

  const houseParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(1.9, 1.45, 1.8, 0.05, 2), [0, -0.1, 0]),
    transformed(createChamferedBox(0.85, 1.15, 0.45, 0.03, 2), [0, -0.26, 0.96]),
  ];
  const houseBody = mergeGeometries(houseParts);
  houseParts.forEach((p) => p.dispose());

  const houseRoofParts: THREE.BufferGeometry[] = [
    transformed(createGabledRoof(1.95, 0.78, 1.85, 0.14), [0, 1.0, 0]),
    transformed(createGabledRoof(0.9, 0.36, 0.5, 0.08), [0, 0.48, 0.96]),
    transformed(createChamferedBox(0.24, 0.65, 0.24, 0.02, 2), [0.55, 1.17, -0.35]),
  ];
  const houseRoof = mergeGeometries(houseRoofParts);
  houseRoofParts.forEach((p) => p.dispose());

  // 10 School Block (10_school_block.jpg) — 8.5 x 6.5 at [9.5, 0, -4.5]
  const schoolPad = createChamferedBox(8.5, 0.24, 6.5, 0.05, 2);
  const schoolCyanTrim = createCyanPadBorder(8.5, 6.5, 0.25);

  const schoolParts: THREE.BufferGeometry[] = [
    // Symmetrical 2-story brick wings + projecting central clock pavilion
    transformed(createChamferedBox(7.8, 2.55, 3.6, 0.07, 2), [0, 1.515, -0.85]),
    transformed(createChamferedBox(2.6, 2.95, 4.0, 0.07, 2), [0, 1.715, -0.75]),
    // Front entrance portico & columns
    transformed(createChamferedBox(2.1, 0.22, 1.2, 0.03, 2), [0, 1.75, 1.55]),
    transformed(new THREE.CylinderGeometry(0.1, 0.12, 1.5, 12), [-0.75, 0.99, 1.95]),
    transformed(new THREE.CylinderGeometry(0.1, 0.12, 1.5, 12), [0.75, 0.99, 1.95]),
  ];
  const schoolBuilding = mergeGeometries(schoolParts);
  schoolParts.forEach((p) => p.dispose());

  // Stone parapet trim, clock housing & courtyard trees
  const schoolTrimParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(8.05, 0.18, 3.85, 0.03, 2), [0, 2.84, -0.85]),
    transformed(createChamferedBox(2.85, 0.22, 4.25, 0.03, 2), [0, 3.24, -0.75]),
    transformed(createChamferedBox(0.95, 0.95, 0.45, 0.04, 2), [0, 3.55, 1.15]),
    // Flagpole in front courtyard
    transformed(new THREE.CylinderGeometry(0.03, 0.04, 2.35, 8), [-1.65, 1.4, 2.2]),
    // Courtyard trees
    transformed(createStylizedTree(0.85), [-3.3, 0.24, 2.1]),
    transformed(createStylizedTree(0.85), [3.3, 0.24, 2.1]),
  ];
  const schoolTrim = mergeGeometries(schoolTrimParts);
  schoolTrimParts.forEach((p) => p.dispose());

  const schoolClock = new THREE.CylinderGeometry(0.36, 0.36, 0.08, 24);
  schoolClock.rotateX(Math.PI / 2);

  // 11 Cold Storage (11_cold_storage.jpg) — 7.5 x 6.5 at [14.5, 0, -13.5]
  const coldStoragePad = createChamferedBox(7.5, 0.24, 6.8, 0.05, 2);
  const coldStorageCyanTrim = createCyanPadBorder(7.5, 6.8, 0.25);

  const warehouseParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(6.8, 2.85, 4.8, 0.07, 2), [0, 1.665, -0.65]),
    // Rooftop refrigeration condensers
    transformed(createChamferedBox(1.25, 0.42, 1.1, 0.04, 2), [1.35, 3.72, -0.65]),
    transformed(createChamferedBox(0.85, 0.35, 0.85, 0.03, 2), [-1.55, 3.65, -0.45]),
  ];
  const warehouseBody = mergeGeometries(warehouseParts);
  warehouseParts.forEach((p) => p.dispose());

  const warehouseRoof = createGabledRoof(7.0, 0.82, 5.0, 0.18);

  // Recessed loading dock frames + 2 white refrigerated box trucks backed in
  const truckParts: THREE.BufferGeometry[] = [];
  for (const tx of [-1.45, 1.45]) {
    // Dock bumper frame
    truckParts.push(
      transformed(createChamferedBox(1.85, 1.85, 0.24, 0.03, 2), [tx, 1.16, 1.82]),
    );
    // Box truck cargo body + cab + wheels
    truckParts.push(
      transformed(createChamferedBox(1.28, 1.38, 2.35, 0.05, 2), [tx, 1.18, 2.95]),
    );
    truckParts.push(
      transformed(createChamferedBox(1.22, 1.15, 0.95, 0.06, 2), [tx, 1.04, 4.65]),
    );
    for (const wz of [2.35, 4.55]) {
      for (const wx of [tx - 0.58, tx + 0.58]) {
        truckParts.push(
          transformed(
            new THREE.CylinderGeometry(0.24, 0.24, 0.16, 16),
            [wx, 0.48, wz],
            [0, 0, Math.PI / 2],
          ),
        );
      }
    }
  }
  const loadingTrucks = mergeGeometries(truckParts);
  truckParts.forEach((p) => p.dispose());

  const coldStorageBeacon = mergeGeometries([
    transformed(new THREE.CylinderGeometry(0.18, 0.22, 0.24, 16), [0, 0.12, 0]),
    transformed(new THREE.SphereGeometry(0.18, 16, 12), [0, 0.24, 0]),
  ]);

  // 12 EV Charging Hub (12_ev_charging_hub.jpg) — 9.5 x 5.5 at [1.5, 0, 14.0]
  const evPad = createChamferedBox(9.6, 0.22, 5.6, 0.05, 2);
  const evCyanTrim = createCyanPadBorder(9.6, 5.6, 0.23);

  // Gull-wing / Y-profile modern canopy + glowing cyan edge fascia
  const evCanopy = mergeGeometries([
    transformed(
      createChamferedBox(9.2, 0.22, 2.4, 0.04, 2),
      [0, 2.75, -1.05],
      [0.12, 0, 0],
    ),
    transformed(
      createChamferedBox(9.2, 0.22, 2.4, 0.04, 2),
      [0, 2.75, 1.05],
      [-0.12, 0, 0],
    ),
  ]);

  const evCanopyGlow = mergeGeometries([
    transformed(new THREE.BoxGeometry(9.25, 0.08, 0.08), [0, 2.88, -2.22]),
    transformed(new THREE.BoxGeometry(9.25, 0.08, 0.08), [0, 2.88, 2.22]),
  ]);

  const colParts: THREE.BufferGeometry[] = [];
  for (const cx of [-2.8, 2.8]) {
    colParts.push(
      transformed(createChamferedBox(0.32, 2.55, 0.42, 0.03, 2), [cx, 1.48, 0]),
    );
  }
  const evCanopyColumns = mergeGeometries(colParts);
  colParts.forEach((p) => p.dispose());

  const evBayGeo = mergeGeometries([
    transformed(createChamferedBox(1.18, 0.06, 0.12, 0.02, 2), [0, 0.18, -1.05]),
    transformed(createChamferedBox(1.18, 0.06, 0.12, 0.02, 2), [0, 0.18, 1.05]),
    transformed(createChamferedBox(0.12, 0.06, 2.1, 0.02, 2), [-0.52, 0.18, 0]),
    transformed(createChamferedBox(0.12, 0.06, 2.1, 0.02, 2), [0.52, 0.18, 0]),
  ]);

  const evChargerPedestal = mergeGeometries([
    transformed(createChamferedBox(0.36, 1.38, 0.28, 0.04, 2), [0, 0.9, -1.35]),
    transformed(createChamferedBox(0.46, 0.14, 0.38, 0.03, 2), [0, 0.29, -1.35]),
  ]);

  // Sleek parked EV sedans in front bays
  const carParts: THREE.BufferGeometry[] = [];
  for (const vx of [-2.96, -1.48, 1.48, 2.96]) {
    carParts.push(
      transformed(createChamferedBox(0.95, 0.44, 1.85, 0.08, 2), [vx, 0.48, 0.85]),
    );
    carParts.push(
      transformed(createChamferedBox(0.82, 0.36, 1.05, 0.08, 2), [vx, 0.82, 0.78]),
    );
  }
  const evParkedCars = mergeGeometries(carParts);
  carParts.forEach((p) => p.dispose());

  // 13 Water Pump House (13_water_pump_house.jpg) — 4.8 x 4.2 at [-11.2, 0, 12.5]
  const weirParts: THREE.BufferGeometry[] = [
    transformed(createChamferedBox(1.6, 0.65, 2.6, 0.04, 2), [-0.4, 0.05, 0]),
    transformed(createChamferedBox(1.8, 0.88, 0.22, 0.03, 2), [-0.4, 0.18, -1.25]),
    transformed(createChamferedBox(1.8, 0.88, 0.22, 0.03, 2), [-0.4, 0.18, 1.25]),
  ];
  const intakeWeir = mergeGeometries(weirParts);
  weirParts.forEach((p) => p.dispose());

  const pumpPad = createChamferedBox(4.8, 0.22, 4.4, 0.05, 2);
  const pumpHouseBody = mergeGeometries([
    transformed(createChamferedBox(3.6, 2.05, 3.2, 0.06, 2), [0, 1.245, -0.2]),
    // Wall-mounted electrical control box
    transformed(createChamferedBox(0.45, 0.62, 0.22, 0.03, 2), [1.1, 1.15, 1.48]),
  ]);

  // 3 blue intake suction pipes from river weir + exterior electric motor pump skid
  const bluePipeParts: THREE.BufferGeometry[] = [];
  for (const pz of [-0.85, -0.2, 0.45]) {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-2.65, -0.05, pz),
      new THREE.Vector3(-2.65, 0.82, pz),
      new THREE.Vector3(-1.75, 0.82, pz),
    ]);
    bluePipeParts.push(new THREE.TubeGeometry(curve, 16, 0.14, 12, false));
  }
  // Exterior centrifugal pump & electric motor skid on front side
  bluePipeParts.push(
    transformed(createChamferedBox(1.45, 0.24, 0.65, 0.03, 2), [0, 0.34, 1.75]),
  );
  bluePipeParts.push(
    transformed(
      new THREE.CylinderGeometry(0.24, 0.24, 0.68, 16),
      [0.32, 0.64, 1.75],
      [0, 0, Math.PI / 2],
    ),
  );
  bluePipeParts.push(
    transformed(new THREE.CylinderGeometry(0.28, 0.28, 0.32, 16), [-0.32, 0.64, 1.75]),
  );
  const pumpSuctionPipes = mergeGeometries(bluePipeParts);
  bluePipeParts.forEach((p) => p.dispose());

  const pumpHouseRoof = createGabledRoof(3.8, 0.82, 3.4, 0.18);

  const pumpGlow = mergeGeometries([
    transformed(new THREE.CylinderGeometry(0.14, 0.16, 0.26, 16), [0, 0.13, 0]),
    transformed(new THREE.SphereGeometry(0.14, 16, 12), [0, 0.26, 0]),
  ]);

  // 14 Elevated Tank and Conduits (14_elevated_tank_and_conduits.jpg) — 4.5 x 4.5 at [-6.3, 0, 14.0]
  const tankPad = createChamferedBox(4.5, 0.22, 4.5, 0.05, 2);
  const tankCyanTrim = createCyanPadBorder(4.5, 4.5, 0.23);

  const towerParts: THREE.BufferGeometry[] = [
    createLatticeTower(2.55, 2.15, 2.2, 2, 0.075),
    // Central vertical riser pipe
    transformed(new THREE.CylinderGeometry(0.22, 0.24, 2.2, 16), [0, 1.2, 0]),
    // Circumferential catwalk platform & handrail
    transformed(
      new THREE.TorusGeometry(2.02, 0.065, 10, 36),
      [0, 2.25, 0],
      [Math.PI / 2, 0, 0],
    ),
    transformed(
      new THREE.TorusGeometry(2.02, 0.03, 8, 36),
      [0, 2.75, 0],
      [Math.PI / 2, 0, 0],
    ),
    // Vertical access ladder rails up the side of the tower & tank
    transformed(new THREE.CylinderGeometry(0.025, 0.025, 5.9, 8), [1.45, 3.15, 1.45]),
    transformed(new THREE.CylinderGeometry(0.025, 0.025, 5.9, 8), [1.72, 3.15, 1.25]),
  ];
  for (let ly = 0.5; ly <= 5.8; ly += 0.42) {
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

  const tankShellParts: THREE.BufferGeometry[] = [
    new THREE.CylinderGeometry(1.85, 1.85, 3.8, 36, 4),
    transformed(new THREE.ConeGeometry(1.94, 0.62, 36, 1), [0, 2.21, 0]),
  ];
  const tankShell = mergeGeometries(tankShellParts);
  tankShellParts.forEach((p) => p.dispose());

  const tankWaterFill = new THREE.CylinderGeometry(1.74, 1.74, 3.8, 32, 4);

  // Exact contract conduit waypoints with rounded elbows
  const powerPath = createRoundedConduitPath(
    [
      [-7.5, 0.12, -15.5],
      [-6.5, 0.12, -9.0],
      [1.5, 0.12, -8.5],
      [3.2, 0.12, -4.5],
      [3.2, 0.12, 6.0],
      [1.5, 0.12, 14.0],
    ],
    0.75,
  );
  const powerTubes = new THREE.TubeGeometry(powerPath, 120, 0.11, 12, false);

  const waterPath = createRoundedConduitPath(
    [
      [-13.8, -0.1, 12.5],
      [-11.2, 0.08, 12.5],
      [-6.3, 0.08, 14.0],
      [-6.3, 0.08, 8.5],
      [2.5, 0.08, 8.5],
      [9.5, 0.08, 6.0],
    ],
    0.65,
  );
  const waterPipes = new THREE.TubeGeometry(waterPath, 110, 0.09, 12, false);

  return {
    terrainTop,
    terrainTopsoil,
    terrainBedrock,
    riverWater,
    riverBed,
    riverBanks,
    roadSurface,
    roadMarkings,
    terrainTrees,
    substationPad,
    substationCyanTrim,
    perimeterFence,
    gantryBusbars,
    transformerBody,
    radiatorFins,
    windingGlow,
    warningRing,
    utilityPad,
    utilityCyanTrim,
    transmissionPylons,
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
    hospitalCross,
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
    houseBody,
    houseRoof,
    schoolPad,
    schoolCyanTrim,
    schoolBuilding,
    schoolTrim,
    schoolClock,
    coldStoragePad,
    coldStorageCyanTrim,
    warehouseBody,
    warehouseRoof,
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
    powerTubes,
    waterPipes,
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
    terrainSurface: materialFor("terrain_matte", "#78A65A"),
    topsoilEarth: materialFor("cutaway_earth", "#7C6350"),
    bedrockEarth: materialFor("cutaway_earth", "#3A4752"),
    riverChannel: materialFor("water_translucent", "#1F8FBF", { opacity: 0.85 }),
    riverBed: materialFor("cutaway_earth", "#1E293B"),
    riverBanks: materialFor("concrete", "#B8A99A"),
    roadNetwork: materialFor("asphalt", "#263038"),
    roadMarkings: materialFor("painted_architectural", "#FFFFFF"),
    foliageGreen: materialFor("terrain_matte", "#5E8C43"),

    concretePad: materialFor("concrete", "#CBD5E1"),
    cyanPadTrim: materialFor("emissive_indicator", "#00E5FF", {
      emissiveIntensity: 1.15,
    }),

    perimeterFence: materialFor("structural_steel", "#607D8B"),
    gantryBusbars: materialFor("structural_steel", "#455A64"),

    transformerBody: materialFor("structural_steel", "#78909C"),
    radiatorFins: materialFor("structural_steel", "#37474F"),
    transformerGlow: materialFor("emissive_indicator", "#FF8F00"),
    warningRing: materialFor("emissive_indicator", "#00E5FF"),

    transmissionPylons: materialFor("structural_steel", "#64748B"),
    utilityBreaker: materialFor("emissive_indicator", "#00E5FF"),

    solarFrames: materialFor("structural_steel", "#64748B"),
    pvPanels: materialFor("pv_silicon", "#FFFFFF"),

    bess0: materialFor("painted_architectural", "#E2E8F0"),
    bess1: materialFor("painted_architectural", "#E2E8F0"),
    bess2: materialFor("painted_architectural", "#E2E8F0"),
    bessVentsTrim: materialFor("painted_architectural", "#334155"),
    bessSocBar: materialFor("emissive_indicator", "#00E676"),
    bessSocHousing: materialFor("tank_glass_shell", "#B0BEC5", { opacity: 0.28 }),

    hospitalBuilding: materialFor("painted_architectural", "#FFFFFF", {
      map: TEX.hospitalFacade,
      bumpMap: TEX.hospitalFacade,
      bumpScale: 0.015,
    }),
    hospitalAccent: materialFor("painted_architectural", "#D32F2F"),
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
    homesRoof: materialFor("painted_architectural", "#37474F"),

    schoolBuilding: materialFor("painted_architectural", "#FFFFFF", {
      map: TEX.schoolFacade,
      bumpMap: TEX.schoolFacade,
      bumpScale: 0.015,
    }),
    schoolTrim: materialFor("painted_architectural", "#EFE5D8"),
    schoolClock: materialFor("painted_architectural", "#FFFFFF", {
      map: TEX.clockFace,
    }),

    warehouseBody: materialFor("painted_architectural", "#E2E8F0"),
    warehouseRoof: materialFor("painted_architectural", "#3B8E8C"),
    loadingTrucks: materialFor("painted_architectural", "#F8FAFC"),
    coldStorageBeacon: materialFor("emissive_indicator", "#00E5FF"),

    evCanopy: materialFor("painted_architectural", "#F1F5F9"),
    evPedestal: materialFor("painted_architectural", "#334155"),
    evCars: materialFor("painted_architectural", "#3B82F6"),

    intakeWeir: materialFor("concrete", "#90A4AE"),
    pumpHouseBody: materialFor("painted_architectural", "#CBD5E1"),
    pumpHouseRoof: materialFor("painted_architectural", "#1E4E8C"),
    pumpGlow: materialFor("emissive_indicator", "#29B6F6"),

    tankLatticeLegs: materialFor("structural_steel", "#607D8B"),
    tankShell: materialFor("tank_glass_shell", "#B0BEC5", { opacity: 0.35 }),
    tankWaterFill: materialFor("emissive_indicator", "#29B6F6"),
    powerTubes: createPowerTubesMaterial(),
    waterPipes: materialFor("tank_glass_shell", "#0B3D5C", { opacity: 0.3 }),
  };

  // InstancedMesh: 6 Residential Houses centered inside [9.5, 0, 6.0]
  const wallHexes = ["#E6B86A", "#7DA2C4", "#C97A7E"];
  const homesWallMat = materialFor("painted_architectural", "#FFFFFF", {
    map: TEX.houseFacade,
    bumpMap: TEX.houseFacade,
    bumpScale: 0.012,
    emissive: new THREE.Color("#FFD54F"),
    emissiveMap: TEX.houseEmissive,
    emissiveIntensity: 0.85,
  });
  (homesWallMat as THREE.MeshStandardMaterial).vertexColors = true;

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
    const x = 6.5 + (i % 3) * 3.0;
    const y = 1.0;
    const z = 4.6 + Math.floor(i / 3) * 2.8;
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

  // InstancedMesh: 6 EV Charging Bays inside [1.5, 0, 14.0]
  const evBayMat = materialFor("emissive_indicator", "#FFFFFF");
  (evBayMat as THREE.MeshStandardMaterial).vertexColors = true;

  const evBaysInst = new THREE.InstancedMesh(GEO.evBayGeo.clone(), evBayMat, 6);
  evBaysInst.name = "ev_bays_instanced";

  const evPedestalsInst = new THREE.InstancedMesh(
    GEO.evChargerPedestal,
    mats.evPedestal,
    6,
  );
  evPedestalsInst.name = "ev_charger_pedestals";

  const bayColors = new Float32Array(6 * 3);
  const cyan = new THREE.Color("#00E5FF");
  for (let i = 0; i < 6; i++) {
    const x = 1.5 + (i - 2.5) * 1.48;
    const y = 0.05;
    const z = 14.0;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    evBaysInst.setMatrixAt(i, dummy.matrix);
    evPedestalsInst.setMatrixAt(i, dummy.matrix);

    bayColors[i * 3] = cyan.r;
    bayColors[i * 3 + 1] = cyan.g;
    bayColors[i * 3 + 2] = cyan.b;
  }
  evBaysInst.instanceMatrix.needsUpdate = true;
  evPedestalsInst.instanceMatrix.needsUpdate = true;
  evBaysInst.geometry.setAttribute(
    "instanceColor",
    new THREE.InstancedBufferAttribute(bayColors, 3),
  );

  return {
    mats,
    homesWallMat,
    evBayMat,
    homesInst,
    homesRoofInst,
    homeColors,
    evBaysInst,
    evPedestalsInst,
    bayColors,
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
}

export function Assets({ state, worstCaseHotspot, simHourRender }: AssetsProps) {
  const bundle = useMemo(() => createViewportAssets(), []);

  useEffect(() => {
    return () => {
      bundle.homesInst.geometry.dispose();
      bundle.evBaysInst.geometry.dispose();
      bundle.homesWallMat.dispose();
      bundle.evBayMat.dispose();
      Object.values(bundle.mats).forEach((m) => m.dispose());
    };
  }, [bundle]);

  const refs = useRef<MeshRefs>({
    evBays: bundle.evBaysInst,
    evBaysInstanceColors: bundle.bayColors,
    homes: bundle.homesInst,
    homesInstanceColors: bundle.homeColors,
    bessVents: [null, null, null],
  });

  const uv = useRef<UvOffsets>({
    powerTubes: { current: 0 },
    waterPipes: { current: 0 },
  });

  const clockRef = useRef(0);
  const { scene } = useThree();

  useFrame((_state, delta) => {
    clockRef.current += delta;
    if (!state) return;

    applyStateToMeshRefs(
      scene,
      refs.current,
      uv.current,
      state,
      clockRef.current,
      delta,
      worstCaseHotspot,
      simHourRender,
    );
  });

  const { mats } = bundle;

  return (
    <>
      {/* 01 Terrain Slab */}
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
          pos={[-14.5, -0.46, 0]}
        />
        <M
          geometry={GEO.riverBanks}
          material={mats.riverBanks}
          name="river_channel_banks"
          pos={[0, 0, 0]}
        />
        <M
          geometry={GEO.riverWater}
          material={mats.riverChannel}
          name="river_channel"
          pos={[-14.5, -0.16, 0]}
          rot={[-Math.PI / 2, 0, 0]}
          meshRef={(m) => (refs.current.riverChannel = m ?? null)}
        />
        <M
          geometry={GEO.roadSurface}
          material={mats.roadNetwork}
          name="road_network"
          pos={[0, 0.015, 0]}
          meshRef={(m) => (refs.current.roadNetwork = m ?? null)}
        />
        <M
          geometry={GEO.roadMarkings}
          material={mats.roadMarkings}
          name="road_lane_markings"
          pos={[0, 0.022, 0]}
        />
        <M
          geometry={GEO.terrainTrees}
          material={mats.foliageGreen}
          name="terrain_foliage_trees"
          pos={[0, 0, 0]}
        />
      </group>

      {/* 02 Substation Yard */}
      <group name="02_substation_yard">
        <M
          geometry={GEO.substationPad}
          material={mats.concretePad}
          name="concrete_pad"
          pos={[-6.5, 0.12, -9]}
          meshRef={(m) => (refs.current.substationPad = m ?? null)}
        />
        <M
          geometry={GEO.substationCyanTrim}
          material={mats.cyanPadTrim}
          name="substation_cyan_trim"
          pos={[-6.5, 0, -9]}
        />
        <M
          geometry={GEO.perimeterFence}
          material={mats.perimeterFence}
          name="perimeter_fence"
          pos={[-6.5, 0.24, -9]}
        />
        <M
          geometry={GEO.gantryBusbars}
          material={mats.gantryBusbars}
          name="gantry_busbars"
          pos={[-6.5, 0.24, -9]}
        />
      </group>

      {/* 03 Transformer 1MVA */}
      <group name="03_transformer_1mva">
        <M
          geometry={GEO.transformerBody}
          material={mats.transformerBody}
          name="transformer_body"
          pos={[-6.5, 0.24, -9]}
        />
        <M
          geometry={GEO.radiatorFins}
          material={mats.radiatorFins}
          name="radiator_fins"
          pos={[-6.5, 0.24, -9]}
        />
        <M
          geometry={GEO.windingGlow}
          material={mats.transformerGlow}
          name="transformer_winding_glow"
          pos={[-6.5, 0.24, -9]}
          meshRef={(m) => (refs.current.transformerGlow = m ?? null)}
        />
        <M
          geometry={GEO.warningRing}
          material={mats.warningRing}
          name="warning_ring"
          pos={[-6.5, 0.3, -9]}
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
          pos={[-7.5, 0, -15.5]}
        />
        <M
          geometry={GEO.utilityCyanTrim}
          material={mats.cyanPadTrim}
          name="utility_cyan_trim"
          pos={[-7.5, 0, -15.5]}
        />
        <M
          geometry={GEO.transmissionPylons}
          material={mats.transmissionPylons}
          name="transmission_pylons"
          pos={[-7.5, 0, -15.5]}
        />
        <M
          geometry={GEO.utilityBreaker}
          material={mats.utilityBreaker}
          name="utility_breaker_status"
          pos={[-6.65, 0.72, -14.55]}
          meshRef={(m) => (refs.current.utilityBreaker = m ?? null)}
        />
      </group>

      {/* 05 Solar Array */}
      <group name="05_solar_array">
        <M
          geometry={GEO.solarPad}
          material={mats.concretePad}
          name="solar_pad"
          pos={[4, 0.11, -14.5]}
        />
        <M
          geometry={GEO.solarCyanTrim}
          material={mats.cyanPadTrim}
          name="solar_cyan_trim"
          pos={[4, 0, -14.5]}
        />
        <M
          geometry={GEO.solarFrames}
          material={mats.solarFrames}
          name="solar_frames"
          pos={[4, 0, -14.5]}
        />
        <M
          geometry={GEO.pvPanels}
          material={mats.pvPanels}
          name="pv_panels_emissive"
          pos={[4, 0, -14.5]}
          meshRef={(m) => (refs.current.solarPanels = m ?? null)}
        />
        <M
          geometry={GEO.solarCombinerGlow}
          material={mats.cyanPadTrim}
          name="solar_combiner_display"
          pos={[4, 0.58, -14.16]}
        />
      </group>

      {/* 06 Battery BESS */}
      <group name="06_battery_bess">
        <M
          geometry={GEO.bessPad}
          material={mats.concretePad}
          name="bess_pad"
          pos={[1.5, 0.11, -8.5]}
        />
        <M
          geometry={GEO.bessCyanTrim}
          material={mats.cyanPadTrim}
          name="bess_cyan_trim"
          pos={[1.5, 0, -8.5]}
        />
        {[0, 1, 2].map((i) => {
          const cx = 1.2 + (i - 1) * 2.1;
          const containerMats = [mats.bess0, mats.bess1, mats.bess2];
          return (
            <group key={i}>
              <M
                geometry={GEO.bessContainer}
                material={containerMats[i]}
                name={`bess_containers_${i}`}
                pos={[cx, 0, -8.5]}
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
                pos={[cx, 0, -8.5]}
              />
              <M
                geometry={GEO.bessDoorLed}
                material={mats.cyanPadTrim}
                name={`bess_door_led_${i}`}
                pos={[cx + 0.42, 1.05, -6.68]}
              />
            </group>
          );
        })}
        <M
          geometry={GEO.bessSocHousing}
          material={mats.bessSocHousing}
          name="bess_soc_housing"
          pos={[4.5, 1.65, -8.5]}
        />
        <M
          geometry={GEO.bessSocBar}
          material={mats.bessSocBar}
          name="bess_soc_bar"
          pos={[4.5, 1.6, -8.5]}
          meshRef={(m) => (refs.current.bessSocBar = m ?? null)}
        />
      </group>

      {/* 07 Hospital Tier 1 */}
      <group name="07_hospital_tier1">
        <M
          geometry={GEO.hospitalPad}
          material={mats.concretePad}
          name="hospital_pad"
          pos={[-6, 0.12, 3.5]}
        />
        <M
          geometry={GEO.hospitalCyanTrim}
          material={mats.cyanPadTrim}
          name="hospital_cyan_trim"
          pos={[-6, 0, 3.5]}
        />
        <M
          geometry={GEO.hospitalBuilding}
          material={mats.hospitalBuilding}
          name="hospital_building"
          pos={[-6, 0, 3.5]}
          meshRef={(m) => (refs.current.hospitalBuilding = m ?? null)}
        />
        <M
          geometry={GEO.hospitalCross}
          material={mats.hospitalAccent}
          name="hospital_medical_cross"
          pos={[-6, 0, 3.5]}
        />
        <M
          geometry={GEO.helipadPad}
          material={mats.helipadPad}
          name="helipad_pad"
          pos={[-5.15, 3.98, 2.25]}
          meshRef={(m) => (refs.current.helipad = m ?? null)}
        />
        <M
          geometry={GEO.telecomTower}
          material={mats.telecomTower}
          name="clinic_telecom_tower"
          pos={[-3.0, 3.88, 1.85]}
          meshRef={(m) => (refs.current.telecomTower = m ?? null)}
        />
      </group>

      {/* 08 Dedicated Generator */}
      <group name="08_dedicated_generator">
        <M
          geometry={GEO.generatorPad}
          material={mats.concretePad}
          name="diesel_gen_pad"
          pos={[0.2, 0.11, 5.2]}
        />
        <M
          geometry={GEO.generatorCyanTrim}
          material={mats.cyanPadTrim}
          name="diesel_gen_cyan_trim"
          pos={[0.2, 0, 5.2]}
        />
        <M
          geometry={GEO.generatorSkid}
          material={mats.dieselGenTrim}
          name="diesel_gen_skid"
          pos={[0.2, 0, 5.2]}
        />
        <M
          geometry={GEO.generatorHousing}
          material={mats.dieselGenHousing}
          name="diesel_gen_housing"
          pos={[0.2, 0, 5.2]}
        />
        <M
          geometry={GEO.generatorBeacon}
          material={mats.genBeacon}
          name="gen_status_beacon"
          pos={[1.35, 3.0, 4.58]}
          meshRef={(m) => (refs.current.genBeacon = m ?? null)}
        />
      </group>

      {/* 09 Homes Block — InstancedMesh for 6 houses */}
      <group name="09_homes_block">
        <M
          geometry={GEO.homesPad}
          material={mats.concretePad}
          name="homes_pad"
          pos={[9.5, 0.11, 6.0]}
        />
        <M
          geometry={GEO.homesCyanTrim}
          material={mats.cyanPadTrim}
          name="homes_cyan_trim"
          pos={[9.5, 0, 6.0]}
        />
        <M
          geometry={GEO.homesLawn}
          material={mats.homesLawn}
          name="homes_lawn"
          pos={[9.5, 0.23, 6.0]}
        />
        <primitive object={bundle.homesInst} />
        <primitive object={bundle.homesRoofInst} />
      </group>

      {/* 10 School Block */}
      <group name="10_school_block">
        <M
          geometry={GEO.schoolPad}
          material={mats.concretePad}
          name="school_pad"
          pos={[9.5, 0.12, -4.5]}
        />
        <M
          geometry={GEO.schoolCyanTrim}
          material={mats.cyanPadTrim}
          name="school_cyan_trim"
          pos={[9.5, 0, -4.5]}
        />
        <M
          geometry={GEO.schoolBuilding}
          material={mats.schoolBuilding}
          name="school_building"
          pos={[9.5, 0, -4.5]}
        />
        <M
          geometry={GEO.schoolTrim}
          material={mats.schoolTrim}
          name="school_building_roof"
          pos={[9.5, 0, -4.5]}
        />
        <M
          geometry={GEO.schoolClock}
          material={mats.schoolClock}
          name="school_clock_face"
          pos={[9.5, 3.55, -3.11]}
        />
      </group>

      {/* 11 Cold Storage */}
      <group name="11_cold_storage">
        <M
          geometry={GEO.coldStoragePad}
          material={mats.concretePad}
          name="cold_storage_pad"
          pos={[14.5, 0.12, -13.5]}
        />
        <M
          geometry={GEO.coldStorageCyanTrim}
          material={mats.cyanPadTrim}
          name="cold_storage_cyan_trim"
          pos={[14.5, 0, -13.5]}
        />
        <M
          geometry={GEO.warehouseBody}
          material={mats.warehouseBody}
          name="warehouse_body"
          pos={[14.5, 0, -13.5]}
        />
        <M
          geometry={GEO.warehouseRoof}
          material={mats.warehouseRoof}
          name="warehouse_roof"
          pos={[14.5, 3.48, -14.15]}
        />
        <M
          geometry={GEO.loadingTrucks}
          material={mats.loadingTrucks}
          name="loading_trucks"
          pos={[14.5, 0, -13.5]}
        />
        <M
          geometry={GEO.coldStorageBeacon}
          material={mats.coldStorageBeacon}
          name="cold_storage_beacon"
          pos={[12.2, 3.12, -12.1]}
          meshRef={(m) => (refs.current.coldStorageBeacon = m ?? null)}
        />
      </group>

      {/* 12 EV Charging Hub — InstancedMesh for 6 EV bays */}
      <group name="12_ev_charging_hub">
        <M
          geometry={GEO.evPad}
          material={mats.concretePad}
          name="ev_hub_pad"
          pos={[1.5, 0.11, 14]}
        />
        <M
          geometry={GEO.evCyanTrim}
          material={mats.cyanPadTrim}
          name="ev_hub_cyan_trim"
          pos={[1.5, 0, 14]}
        />
        <M
          geometry={GEO.evCanopy}
          material={mats.evCanopy}
          name="ev_canopy"
          pos={[1.5, 0, 14]}
        />
        <M
          geometry={GEO.evCanopyGlow}
          material={mats.cyanPadTrim}
          name="ev_canopy_glow"
          pos={[1.5, 0, 14]}
        />
        <M
          geometry={GEO.evCanopyColumns}
          material={mats.evPedestal}
          name="ev_canopy_columns"
          pos={[1.5, 0, 14]}
        />
        <M
          geometry={GEO.evParkedCars}
          material={mats.evCars}
          name="ev_parked_vehicles"
          pos={[1.5, 0, 14]}
        />
        <primitive object={bundle.evBaysInst} />
        <primitive object={bundle.evPedestalsInst} />
      </group>

      {/* 13 Water Pump House */}
      <group name="13_water_pump_house">
        <M
          geometry={GEO.intakeWeir}
          material={mats.intakeWeir}
          name="intake_weir"
          pos={[-11.8, 0, 12.5]}
        />
        <M
          geometry={GEO.pumpPad}
          material={mats.concretePad}
          name="pump_house_pad"
          pos={[-10.2, 0.11, 12.5]}
        />
        <M
          geometry={GEO.pumpHouseBody}
          material={mats.pumpHouseBody}
          name="pump_house_body"
          pos={[-10.2, 0, 12.5]}
        />
        <M
          geometry={GEO.pumpSuctionPipes}
          material={mats.pumpHouseRoof}
          name="pump_suction_pipes"
          pos={[-10.2, 0, 12.5]}
        />
        <M
          geometry={GEO.pumpHouseRoof}
          material={mats.pumpHouseRoof}
          name="pump_house_roof"
          pos={[-10.2, 2.66, 12.3]}
        />
        <M
          geometry={GEO.pumpGlow}
          material={mats.pumpGlow}
          name="pump_status_glow"
          pos={[-8.85, 1.75, 13.7]}
          meshRef={(m) => (refs.current.pumpGlow = m ?? null)}
        />
      </group>

      {/* 14 Elevated Tank and Conduits */}
      <group name="14_elevated_tank_and_conduits">
        <M
          geometry={GEO.tankPad}
          material={mats.concretePad}
          name="tank_pad"
          pos={[-6.3, 0.11, 14]}
        />
        <M
          geometry={GEO.tankCyanTrim}
          material={mats.cyanPadTrim}
          name="tank_cyan_trim"
          pos={[-6.3, 0, 14]}
        />
        <M
          geometry={GEO.tankLatticeLegs}
          material={mats.tankLatticeLegs}
          name="tank_lattice_legs"
          pos={[-6.3, 0, 14]}
        />
        <M
          geometry={GEO.tankShell}
          material={mats.tankShell}
          name="tank_shell"
          pos={[-6.3, 4.2, 14]}
        />
        <M
          geometry={GEO.tankWaterFill}
          material={mats.tankWaterFill}
          name="tank_water_fill"
          pos={[-6.3, 2.2, 14]}
          meshRef={(m) => (refs.current.tankFill = m ?? null)}
        />
        <M
          geometry={GEO.powerTubes}
          material={mats.powerTubes}
          name="power_tubes"
          meshRef={(m) => (refs.current.powerTubes = m ?? null)}
        />
        <M
          geometry={GEO.waterPipes}
          material={mats.waterPipes}
          name="water_pipes"
          meshRef={(m) => (refs.current.waterPipes = m ?? null)}
        />
      </group>
    </>
  );
}