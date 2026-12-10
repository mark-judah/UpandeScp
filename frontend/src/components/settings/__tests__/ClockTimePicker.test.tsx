import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ClockTimePicker, label12, to12, to24 } from "../ClockTimePicker";

describe("ClockTimePicker", () => {
  it("reads 24-hour times as AM / PM", () => {
    expect(label12("18:00")).toBe("6:00 PM");
    expect(label12("00:15")).toBe("12:15 AM");
    expect(label12("12:30")).toBe("12:30 PM");
    expect(label12("07:45")).toBe("7:45 AM");
  });

  it("round-trips every quarter hour", () => {
    for (let i = 0; i < 96; i++) {
      const v = `${String(Math.floor(i / 4)).padStart(2, "0")}:${String((i % 4) * 15).padStart(2, "0")}`;
      expect(to24(to12(v))).toBe(v);
    }
  });

  it("sets the hour on the dial, the minute and PM", () => {
    const onChange = vi.fn();
    const { rerender } = render(<ClockTimePicker label="Daily time" value="07:00" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Daily time" }));
    fireEvent.click(screen.getByRole("button", { name: "5 o'clock" }));
    expect(onChange).toHaveBeenLastCalledWith("05:00");
    rerender(<ClockTimePicker label="Daily time" value="05:00" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: ":30" }));
    expect(onChange).toHaveBeenLastCalledWith("05:30");
    rerender(<ClockTimePicker label="Daily time" value="05:30" onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "PM" }));
    expect(onChange).toHaveBeenLastCalledWith("17:30");
  });
});
