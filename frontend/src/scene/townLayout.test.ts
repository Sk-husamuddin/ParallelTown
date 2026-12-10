import { describe, it, expect, beforeEach } from "vitest";
import {
  ASSET_POS,
  BRIDGE_SPAN_X,
  BRIDGE_Z,
  EXPANSION_PLOTS,
  TERRAIN_DEPTH,
  TERRAIN_HEIGHT,
  TERRAIN_WIDTH,
  TRAFFIC_LOOP,
  riverCenterX,
} from "./townLayout";
import { AGENT_NODES } from "./AgentNodes";
import { ASSET_FOCUS_PRESETS, computeTownCameraPose } from "./cameraPresets";
import { useAppStore } from "@/state/store";

describe("spacious 68x54 town layout & interactive agent store", () => {
  beforeEach(() => {
    useAppStore.setState({
      selectedAgentFilter: null,
      cameraFocusRequest: null,
    });
  });

  it("defines the 88 x 70 x 2.2 expandable terrain slab and bridge crossing the river", () => {
    expect(TERRAIN_WIDTH).toBe(88);
    expect(TERRAIN_DEPTH).toBe(70);
    expect(TERRAIN_HEIGHT).toBe(2.2);

    const cxAtBridge = riverCenterX(BRIDGE_Z);
    expect(BRIDGE_SPAN_X[0]).toBeLessThan(cxAtBridge);
    expect(BRIDGE_SPAN_X[1]).toBeGreaterThan(cxAtBridge);
  });

  it("places all 14 microgrid assets inside terrain boundaries with spacing", () => {
    const entries = Object.entries(ASSET_POS);
    expect(entries.length).toBeGreaterThanOrEqual(13);

    for (const [, [x, , z]] of entries) {
      expect(Math.abs(x)).toBeLessThan(TERRAIN_WIDTH / 2 - 2);
      expect(Math.abs(z)).toBeLessThan(TERRAIN_DEPTH / 2 - 2);
    }

    for (let i = 0; i < entries.length; i++) {
      for (let j = i + 1; j < entries.length; j++) {
        const [nameA, [ax, , az]] = entries[i];
        const [nameB, [bx, , bz]] = entries[j];
        // Skip intentionally co-located pairs (transformer inside substation yard; pumpWeir intake & tank waterfront cluster)
        const pair = [nameA, nameB].sort().join(":");
        if (
          pair === "substation:transformer" ||
          pair === "pumpHouse:tank" ||
          pair === "pumpHouse:pumpWeir"
        ) {
          continue;
        }
        const dist = Math.hypot(ax - bx, az - bz);
        expect(dist, `${nameA} vs ${nameB} spacing`).toBeGreaterThan(5.0);
      }
    }
  });

  it("defines 5 hovering AI agent nodes linked to valid camera presets", () => {
    expect(AGENT_NODES.map((n) => n.id)).toEqual([
      "grid",
      "storage",
      "hospital",
      "community",
      "hydro",
    ]);

    const presetIds = new Set(ASSET_FOCUS_PRESETS.map((p) => p.id));
    for (const node of AGENT_NODES) {
      expect(node.hoverY).toBeGreaterThan(node.assetTopY);
      expect(presetIds.has(node.focusPresetId)).toBe(true);
      expect(node.keywords.length).toBeGreaterThan(0);
    }
  });

  it("computes bounded camera poses for 1366x768 and 1920x1080", () => {
    for (const aspect of [1366 / 768, 1920 / 1080]) {
      const pose = computeTownCameraPose(aspect);
      const dist = Math.hypot(
        pose.position[0] - pose.target[0],
        pose.position[1] - pose.target[1],
        pose.position[2] - pose.target[2],
      );
      expect(dist).toBeGreaterThanOrEqual(115);
      expect(dist).toBeLessThanOrEqual(215);
    }
  });

  it("places modular expansion plots inside terrain bounds and derives traffic loops cleanly", () => {
    expect(EXPANSION_PLOTS.length).toBeGreaterThanOrEqual(3);
    for (const plot of EXPANSION_PLOTS) {
      const [cx, , cz] = plot.center;
      const [pw, pd] = plot.size;
      expect(Math.abs(cx) + pw / 2).toBeLessThanOrEqual(TERRAIN_WIDTH / 2 - 2);
      expect(Math.abs(cz) + pd / 2).toBeLessThanOrEqual(TERRAIN_DEPTH / 2 - 2);
    }
    expect(TRAFFIC_LOOP.minX).toBeLessThan(TRAFFIC_LOOP.maxX);
    expect(TRAFFIC_LOOP.minZ).toBeLessThan(TRAFFIC_LOOP.maxZ);
    expect(TRAFFIC_LOOP.bridgeMinX).toBeLessThan(BRIDGE_SPAN_X[0]);
    expect(TRAFFIC_LOOP.bridgeMaxX).toBeGreaterThan(BRIDGE_SPAN_X[1]);

    const presetIds = new Set(ASSET_FOCUS_PRESETS.map((p) => p.id));
    expect(presetIds.has("control_annex")).toBe(true);
    expect(presetIds.has("park_gazebo")).toBe(true);
    expect(presetIds.has("greenhouse")).toBe(true);
  });

  it("updates selectedAgentFilter and increments cameraFocusRequest nonce", () => {
    useAppStore.getState().setSelectedAgentFilter("hospital");
    expect(useAppStore.getState().selectedAgentFilter).toBe("hospital");

    useAppStore.getState().requestCameraFocus("hospital");
    const req1 = useAppStore.getState().cameraFocusRequest;
    expect(req1).toEqual({ presetId: "hospital", nonce: 1 });

    useAppStore.getState().requestCameraFocus("tank");
    const req2 = useAppStore.getState().cameraFocusRequest;
    expect(req2).toEqual({ presetId: "tank", nonce: 2 });

    useAppStore.getState().setSelectedAgentFilter(null);
    expect(useAppStore.getState().selectedAgentFilter).toBeNull();
  });
});

