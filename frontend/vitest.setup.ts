import "@testing-library/jest-dom/vitest";

// Mock canvas for Three.js / Assets in jsdom
const mockCanvas = {
  getContext: () => {
    const ctx: Record<string, any> = {
      fillStyle: "",
      fillRect: () => {},
      clearRect: () => {},
      getImageData: () => ({ data: new Uint8ClampedArray(0) }),
      putImageData: () => {},
      createImageData: () => ({ data: new Uint8ClampedArray(0) }),
      stroke: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      rect: () => {},
      closePath: () => {},
      translate: () => {},
      rotate: () => {},
      scale: () => {},
      save: () => {},
      restore: () => {},
      measureText: () => ({ width: 0 }),
      font: "",
      textAlign: "start",
      textBaseline: "alphabetic",
      globalAlpha: 1,
      globalCompositeOperation: "source-over",
      drawImage: () => {},
      strokeStyle: "",
      lineWidth: 1,
      lineCap: "butt",
      lineJoin: "miter",
      miterLimit: 10,
      shadowBlur: 0,
      shadowColor: "rgba(0,0,0,0)",
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      strokeRect: () => {},
      fill: () => {},
    };
    return ctx;
  },
  width: 1,
  height: 1,
  toDataURL: () => "",
};

if (typeof HTMLCanvasElement !== "undefined") {
  const origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type: string) {
    if (type === "2d") return mockCanvas.getContext(type);
    return origGetContext.call(this, type);
  };
}

if (typeof OffscreenCanvas !== "undefined") {
  const origGetContext = OffscreenCanvas.prototype.getContext;
  OffscreenCanvas.prototype.getContext = function (type: string) {
    if (type === "2d") return mockCanvas.getContext(type);
    return origGetContext.call(this, type);
  };
}

// Mock ResizeObserver for jsdom
if (typeof ResizeObserver === "undefined") {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (globalThis as any).ResizeObserver = class ResizeObserver {
    observe: () => void = () => {};
    unobserve: () => void = () => {};
    disconnect: () => void = () => {};
  };
}
