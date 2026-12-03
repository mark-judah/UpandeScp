import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Pager, clampPage, pageCount, pageSlice } from "@/components/Pager";

describe("pager maths", () => {
  it("counts pages, never fewer than one", () => {
    expect(pageCount(0, 10)).toBe(1);
    expect(pageCount(10, 10)).toBe(1);
    expect(pageCount(11, 10)).toBe(2);
  });

  it("clamps a stale page into range", () => {
    expect(clampPage(9, 25, 10)).toBe(3);
    expect(clampPage(0, 25, 10)).toBe(1);
  });

  it("slices one page, and the short last one", () => {
    const items = Array.from({ length: 23 }, (_, i) => i);
    expect(pageSlice(items, 1, 10)).toEqual(items.slice(0, 10));
    expect(pageSlice(items, 3, 10)).toEqual([20, 21, 22]);
    // a page beyond the end falls back to the last, not an empty table
    expect(pageSlice(items, 7, 10)).toEqual([20, 21, 22]);
  });
});

describe("Pager", () => {
  it("renders nothing when everything fits on one page", () => {
    const { container } = render(<Pager page={1} pageSize={10} total={10} onPage={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("says which rows are shown and turns the page", () => {
    const onPage = vi.fn();
    render(<Pager page={2} pageSize={10} total={23} onPage={onPage} noun="drafts" />);
    expect(screen.getByText(/11-20 of 23 drafts/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Next/ }));
    expect(onPage).toHaveBeenLastCalledWith(3);
    fireEvent.click(screen.getByRole("button", { name: /Prev/ }));
    expect(onPage).toHaveBeenLastCalledWith(1);
  });

  it("disables Prev on the first page and Next on the last", () => {
    const { rerender } = render(<Pager page={1} pageSize={10} total={23} onPage={() => {}} />);
    expect(screen.getByRole("button", { name: /Prev/ })).toBeDisabled();
    rerender(<Pager page={3} pageSize={10} total={23} onPage={() => {}} />);
    expect(screen.getByRole("button", { name: /Next/ })).toBeDisabled();
    expect(screen.getByText(/21-23 of 23/)).toBeInTheDocument();
  });
});
