import { describe, expect, it } from "vitest";
import { followsSystem, resolveTheme } from "./theme";

describe("resolveTheme", () => {
  it("honours an explicit pick whatever the ERP says", () => {
    expect(resolveTheme("light", "Dark", true)).toBe("light");
    expect(resolveTheme("dark", "Light", false)).toBe("dark");
  });
  it("ERP mode follows the desk theme", () => {
    expect(resolveTheme("erp", "Dark", false)).toBe("dark");
    expect(resolveTheme("erp", "Light", true)).toBe("light");
  });
  it("ERP mode on Automatic follows the operating system", () => {
    expect(resolveTheme("erp", "Automatic", true)).toBe("dark");
    expect(resolveTheme("erp", "Automatic", false)).toBe("light");
  });
  it("only listens to the system when ERP mode is Automatic", () => {
    expect(followsSystem("erp", "Automatic")).toBe(true);
    expect(followsSystem("dark", "Automatic")).toBe(false);
    expect(followsSystem("erp", "Dark")).toBe(false);
  });
});
