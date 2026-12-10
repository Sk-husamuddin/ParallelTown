import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";
import StardustStagePreloader, {
  sspSimulated,
  sspEase,
  sspMorph,
  sspRingLit,
  sspAct,
  sspStage,
} from "./stardust-stage-preloader";

describe("StardustStagePreloader pure timeline helpers", () => {
  it("computes monotonic simulated progress and ring bounds", () => {
    expect(sspSimulated(0)).toBe(0);
    expect(sspSimulated(1)).toBe(1);
    expect(sspSimulated(0.5)).toBeGreaterThan(0.3);
    expect(sspEase(0.5)).toBeCloseTo(0.5, 4);
    expect(sspMorph(0.7, 0.1)).toBeCloseTo(1, 4);
    expect(sspRingLit(0.5, 1)).toBe(1);
    expect(sspAct(0.99, 4)).toBe(3);

    const st = sspStage(1920, 1080);
    expect(st.W).toBeGreaterThan(0);
    expect(st.H).toBeGreaterThan(0);
    expect(st.floor).toBeGreaterThan(st.spring);
  });
});

describe("StardustStagePreloader Enter Screen flow", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    let nowMs = 0;
    vi.spyOn(performance, "now").mockImplementation(() => nowMs);
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) =>
      setTimeout(() => {
        nowMs += 20;
        cb(nowMs);
      }, 20) as unknown as number,
    );
    vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("reaches reveal with PARALLELTOWN wordmark, holds for Enter button, and smoothly transitions to Playground children", () => {
    const onComplete = vi.fn();
    const { container } = render(
      <StardustStagePreloader
        word="PARALLELTOWN"
        caption="AUTONOMOUS MICROGRID DIGITAL TWIN"
        enterLabel="ENTER PARALLELTOWN"
        waitForEnter
        durationMs={1000}
        morphMs={500}
        liftMs={400}
        onComplete={onComplete}
      >
        <div data-testid="playground-shell">Live Town Viewport</div>
      </StardustStagePreloader>,
    );

    const root = container.querySelector(".ssp-root") as HTMLElement;
    expect(root).toHaveAttribute("data-phase", "load");

    // Advance past load + morph into reveal
    act(() => {
      vi.advanceTimersByTime(1100);
    });
    expect(root).toHaveAttribute("data-phase", "morph");

    act(() => {
      vi.advanceTimersByTime(550);
    });
    expect(root).toHaveAttribute("data-phase", "reveal");

    // Wait an extended idle period: waitForEnter must keep stage open until Enter is clicked
    act(() => {
      vi.advanceTimersByTime(6000);
    });
    expect(root).toHaveAttribute("data-phase", "reveal");
    expect(onComplete).not.toHaveBeenCalled();

    const enterBtn = screen.getByRole("button", { name: /ENTER PARALLELTOWN/i });
    expect(enterBtn).toBeInTheDocument();

    // Click Enter button -> smooth lift phase -> done & Playground active
    fireEvent.click(enterBtn);
    expect(root).toHaveAttribute("data-phase", "lift");

    act(() => {
      vi.advanceTimersByTime(450);
    });
    expect(root).toHaveAttribute("data-phase", "done");
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("playground-shell")).toBeVisible();
  });
});
