import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Sidebar } from "./Sidebar";

describe("Sidebar cleanup & mobile drawer (Phase 3)", () => {
  it("keeps Playground and Decision Story primary and moves secondary tools under Advanced", () => {
    const onSelect = vi.fn();
    const onCloseMobile = vi.fn();

    render(
      <Sidebar
        active="playground"
        onSelect={onSelect}
        mobileOpen={false}
        onCloseMobile={onCloseMobile}
      />,
    );

    expect(screen.getByTestId("nav-item-playground")).toBeInTheDocument();
    expect(screen.getByTestId("nav-item-decision-story")).toBeInTheDocument();
    expect(screen.queryByTestId("nav-item-physics-lab")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("nav-advanced-toggle"));
    expect(screen.getByTestId("nav-item-physics-lab")).toBeInTheDocument();
    expect(screen.getByTestId("nav-item-futures")).toBeInTheDocument();
    expect(screen.getByTestId("nav-item-scenarios")).toBeInTheDocument();
    expect(screen.getByTestId("nav-item-audit-replay")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("nav-item-decision-story"));
    expect(onSelect).toHaveBeenCalledWith("decision-story");
    expect(onCloseMobile).toHaveBeenCalledTimes(1);
  });

  it("renders mobile drawer when mobileOpen=true", () => {
    render(
      <Sidebar
        active="decision-story"
        onSelect={vi.fn()}
        mobileOpen={true}
        onCloseMobile={vi.fn()}
      />,
    );

    expect(screen.getByLabelText("Mobile navigation")).toBeInTheDocument();
  });
});
