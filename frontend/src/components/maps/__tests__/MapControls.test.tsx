import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MapControls } from "../MapControls";

const props = { onZoomIn: vi.fn(), onZoomOut: vi.fn(), onToggle3d: vi.fn(), basemap: "street" as never, onBasemap: vi.fn() };

describe("MapControls view button", () => {
  it("is a square (top view) from the tilted view and a cube (tilted view) from the top view, never the words 2D / 3D", () => {
    const { container, rerender } = render(<MapControls {...props} is3d />);
    const btn = screen.getByRole("button", { name: "Switch to top view (2D)" });
    expect(btn.textContent).toBe("");
    expect(btn.querySelector("svg.lucide-square")).toBeTruthy();
    expect(btn.querySelector("svg.lucide-box")).toBeTruthy();
    expect(btn.querySelector(".scp-swap")!.classList.contains("is-3d")).toBe(true);
    rerender(<MapControls {...props} is3d={false} />);
    expect(screen.getByRole("button", { name: "Switch to tilted view (3D)" })).toBeTruthy();
    expect(container.querySelector(".scp-swap")!.classList.contains("is-3d")).toBe(false);
  });

  it("hide3d fades the button out and makes it inert, keeping its place; it returns when shown again", () => {
    const { container, rerender } = render(<MapControls {...props} is3d hide3d />);
    const btn = container.querySelector(".scp-view-btn") as HTMLElement;
    expect(btn.getAttribute("data-hidden")).toBe("true");
    expect(btn.hasAttribute("inert")).toBe(true);
    rerender(<MapControls {...props} is3d hide3d={false} />);
    const back = container.querySelector(".scp-view-btn") as HTMLElement;
    expect(back.hasAttribute("data-hidden")).toBe(false);
    expect(back.hasAttribute("inert")).toBe(false);
  });
});
