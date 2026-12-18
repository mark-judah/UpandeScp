/** The roses section listed Lokitela's avocado plans: the page now asks for its crop only. */
import { render, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ summary: vi.fn(async (_a: Record<string, unknown>) => []) }));
vi.mock("@/lib/lifecycle-api", async (orig) => ({
  ...(await orig<typeof import("@/lib/lifecycle-api")>()),
  fetchLifecycleSummary: (a: Record<string, unknown>) => api.summary(a),
}));

const { ChemicalProgress } = await import("@/pages/ChemicalProgress");

describe("Chemical Progress is crop-scoped", () => {
  it("sends the route's crop with the summary request", async () => {
    render(<ChemicalProgress initialCrop="Rose" />);
    await waitFor(() => expect(api.summary).toHaveBeenCalled());
    expect(api.summary.mock.calls[0][0]).toMatchObject({ crop: "Rose" });
  });
});
