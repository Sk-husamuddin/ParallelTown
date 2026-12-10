/**
 * WebSocket guard tests.
 *
 * - Only ONE shared WsClient instance may exist (dev-only assertion logs
 *   error on a second instance).
 * - connect() while already open refuses to open a second connection.
 * - Status transitions: offline -> reconnecting -> connected -> offline.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { WsClient, wsClient } from "./client";

const WS_URL = "ws://localhost:8000/ws";

beforeEach(() => {
  const FakeWebSocket = class {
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
    set onmessage(fn: ((e: any) => void) | null) {}
    get onmessage() { return null; }
    set onerror(fn: ((e: any) => void) | null) {}
    get onerror() { return null; }
    addEventListener() {}
    removeEventListener() {}
    send() {}
    close() { this.readyState = FakeWebSocket.CLOSED; this._onclose?.(null); }
    triggerOpen() {
      this.readyState = FakeWebSocket.OPEN;
      this._onopen?.(null);
    }
    triggerClose() {
      this.readyState = FakeWebSocket.CLOSED;
      this._onclose?.(null);
    }
  };
  vi.stubGlobal("WebSocket", FakeWebSocket);
  // Reset instance counting so each test starts from a clean slate.
  (WsClient as any).instanceCount = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
  wsClient.disconnect();
});

describe("WsClient singleton guard", () => {
  it("logs an error when a second instance is created in development", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("process", { env: { NODE_ENV: "development" } });

    new WsClient();
    expect((WsClient as any).instanceCount).toBe(1);

    new WsClient();
    expect((WsClient as any).instanceCount).toBe(2);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("second WsClient instance"),
    );

    errorSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it("refuses connect() while already open (no second connection)", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("process", { env: { NODE_ENV: "development" } });

    const client = new WsClient();
    client.connect();
    expect(client.getStatus()).toBe("reconnecting");

    // Simulate the socket opening
    (client as any).socket?.triggerOpen();
    expect(client.getStatus()).toBe("connected");

    // A second connect() while open must be refused
    client.connect();
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("refusing to open a second connection"),
    );
    errorSpy.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe("WsClient status transitions", () => {
  it("goes offline -> reconnecting -> connected -> offline", () => {
    const client = new WsClient();
    expect(client.getStatus()).toBe("offline");

    client.connect();
    expect(client.getStatus()).toBe("reconnecting");

    (client as any).socket?.triggerOpen();
    expect(client.getStatus()).toBe("connected");
    expect(client.isOpen()).toBe(true);

    client.disconnect();
    expect(client.getStatus()).toBe("offline");
    expect(client.isOpen()).toBe(false);
  });

  it("reconnects with backoff after an unplanned close", () => {
    const client = new WsClient();
    client.connect();
    (client as any).socket?.triggerOpen();
    expect(client.getStatus()).toBe("connected");

    // Unplanned close (not manual) -> reconnecting with backoff timer set
    (client as any).socket?.triggerClose();
    expect(client.getStatus()).toBe("reconnecting");

    // Manually disconnecting should stop reconnecting and go offline
    client.disconnect();
    expect(client.getStatus()).toBe("offline");
  });
});

describe("WsClient connect idempotency", () => {
  it("connect() while CONNECTING reuses existing socket (no second socket)", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("process", { env: { NODE_ENV: "development" } });

    const client = new WsClient();
    client.connect();
    expect(client.getStatus()).toBe("reconnecting");

    const firstSocket = (client as any).socket;
    expect(firstSocket.readyState).toBe(WebSocket.CONNECTING);

    // Second connect() while CONNECTING — must NOT create a new socket
    client.connect();
    expect((client as any).socket).toBe(firstSocket);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("already CONNECTING"),
    );

    errorSpy.mockRestore();
    vi.unstubAllGlobals();
  });

  it("onceOpen() resolves immediately when socket already open", async () => {
    const client = new WsClient();
    client.connect();
    (client as any).socket?.triggerOpen();

    await client.onceOpen();
    expect(client.isOpen()).toBe(true);
  });

  it("onceOpen() waits for socket to open, multiple callers all resolve", async () => {
    const client = new WsClient();
    client.connect();

    const p1 = client.onceOpen();
    const p2 = client.onceOpen();

    // Neither resolved yet (socket still CONNECTING)
    expect(client.isOpen()).toBe(false);

    // Simulate open — both promises resolve
    (client as any).socket?.triggerOpen();

    await Promise.all([p1, p2]);
    expect(client.isOpen()).toBe(true);
  });

  it("onceOpen() attaches after socket already open (resolves immediately)", async () => {
    const client = new WsClient();
    client.connect();
    (client as any).socket?.triggerOpen();

    // Attach onceOpen after open — should resolve immediately
    await client.onceOpen();
    expect(client.getStatus()).toBe("connected");
  });
});
