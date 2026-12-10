/**
 * BootScreen tests.
 *
 * Verifies boot completes without hard-depending on the WebSocket:
 *   - WS never opens: boot continues (health + state are required)
 *   - WS slow (>3s): boot continues, ws not marked done
 *   - WS opens before onceOpen attached: boot completes, ws marked done
 *   - Health/state fail: "Backend not reachable" error shown
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { BootScreen } from "./BootScreen";
import { useBootStore } from "@/state/bootStore";
import { wsClient, WsClient } from "@/api/client";

const WS_URL = "ws://localhost:8000/ws";

class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;

  url: string;
  readyState: number;
  private _onopen: ((e: any) => void) | null = null;
  private _onclose: ((e: any) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
  }

  set onopen(fn: ((e: any) => void) | null) { this._onopen = fn; }
  get onopen() { return this._onopen; }
  set onclose(fn: ((e: any) => void) | null) { this._onclose = fn; }
  get onclose() { return this._onclose; }
  set onmessage(_fn: any) {}
  get onmessage() { return null; }
  set onerror(_fn: any) {}
  get onerror() { return null; }
  addEventListener() {}
  removeEventListener() {}
  send() {}
  close() { this.readyState = FakeWebSocket.CLOSED; this._onclose?.(null); }
  triggerOpen() { this.readyState = FakeWebSocket.OPEN; this._onopen?.(null); }
  triggerClose() { this.readyState = FakeWebSocket.CLOSED; this._onclose?.(null); }
}

let fakeWSInstance: FakeWebSocket | null = null;

beforeEach(() => {
  // Reset boot store
  useBootStore.setState({
    done: [],
    error: null,
  });

  // Reset WsClient singleton
  wsClient.disconnect();
  (WsClient as any).instanceCount = 0;

  // Mock WebSocket — capture the instance created by wsClient.connect()
  vi.stubGlobal("WebSocket", FakeWebSocket as any);

  // Mock document.fonts
  Object.defineProperty(document, "fonts", {
    value: { ready: Promise.resolve() },
    configurable: true,
  });

  // Mock fetch — default: health and state both OK
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    if (String(url).includes("/health")) {
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (String(url).includes("/state")) {
      return new Response(JSON.stringify({ scenario_id: "baseline" }), { status: 200 });
    }
    return new Response(JSON.stringify({}), { status: 404 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  wsClient.disconnect();
});

function getSocket(): FakeWebSocket | null {
  return (wsClient as any).socket as FakeWebSocket | null;
}

describe("BootScreen — WS independence", () => {
  it("boot completes when WS never opens (health + state OK)", async () => {
    const onComplete = vi.fn();
    render(<BootScreen onComplete={onComplete} />);

    // WS never opens — but health + state return 200
    await waitFor(() => expect(onComplete).toHaveBeenCalled(), { timeout: 10000 });
  });

  it("boot completes when WS is slow (>3s timeout)", async () => {
    const onComplete = vi.fn();
    render(<BootScreen onComplete={onComplete} />);

    // Open WS after 15s — well beyond boot's 3s WS timeout
    setTimeout(() => {
      getSocket()?.triggerOpen();
    }, 15000);

    await waitFor(() => expect(onComplete).toHaveBeenCalled(), { timeout: 10000 });

    // ws should NOT be marked done (boot continued without it)
    expect(useBootStore.getState().done).not.toContain("ws");
  });

  it("boot completes and marks ws done when WS opens before 3s", async () => {
    const onComplete = vi.fn();
    render(<BootScreen onComplete={onComplete} />);

    // WS opens quickly
    setTimeout(() => {
      getSocket()?.triggerOpen();
    }, 100);

    await waitFor(() => expect(onComplete).toHaveBeenCalled(), { timeout: 10000 });

    // ws should be marked done
    expect(useBootStore.getState().done).toContain("ws");
  });
});

describe("BootScreen — backend failure", () => {
  it("shows 'Backend not reachable' when /health fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/health")) {
        return new Response(JSON.stringify({}), { status: 500 });
      }
      if (String(url).includes("/state")) {
        return new Response(JSON.stringify({ scenario_id: "baseline" }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }));
    const onComplete = vi.fn();
    render(<BootScreen onComplete={onComplete} />);

    await waitFor(() => screen.getByText("Backend not reachable"), { timeout: 10000 });
    expect(onComplete).not.toHaveBeenCalled();
  });

  it("shows 'Backend not reachable' when /state fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/health")) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      if (String(url).includes("/state")) {
        return new Response(JSON.stringify({}), { status: 500 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    }));
    const onComplete = vi.fn();
    render(<BootScreen onComplete={onComplete} />);

    await waitFor(() => screen.getByText("Backend not reachable"), { timeout: 10000 });
    expect(onComplete).not.toHaveBeenCalled();
  });
});
