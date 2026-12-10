import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";

const changeTeamMember = vi.fn();
const searchEmployees = vi.fn();
vi.mock("@/lib/teams-api", () => ({
  changeTeamMember: (...a: unknown[]) => changeTeamMember(...a),
}));
vi.mock("@/lib/spray-plan-creator-api", () => ({
  searchEmployees: (...a: unknown[]) => searchEmployees(...a),
}));

import { SprayTeamEditor } from "../SprayTeamEditor";

const members = [
  { employee: "E1", employee_name: "Ann", role: "Supervisor" },
  { employee: "E2", employee_name: "Bob", role: "Sprayer" },
];
const teams = [{ name: "Team A", custom_farm: "Main", members }];

function setup(team: string) {
  const onMembersChange = vi.fn();
  const onTeamUpdated = vi.fn();
  render(
    <SprayTeamEditor
      teams={teams}
      team={team}
      onTeamChange={vi.fn()}
      members={members.map((m) => ({ ...m }))}
      onMembersChange={onMembersChange}
      onTeamUpdated={onTeamUpdated}
    />,
  );
  return { onMembersChange, onTeamUpdated };
}

const saved = (ms: typeof members) => ({
  name: "Team A", team_name: "Team A", enabled: 1, farm: "Main", members: ms,
});

beforeEach(() => {
  changeTeamMember.mockReset();
  searchEmployees.mockReset();
});

describe("SprayTeamEditor permanent edits", () => {
  it("states that changes apply to the team for future plans", () => {
    setup("Team A");
    expect(screen.getByText(/for future plans too/)).toBeTruthy();
    expect(screen.getByText(/Plans already made keep their own crews/)).toBeTruthy();
  });

  it("asks first, then removes through the team endpoint and mirrors the roster", async () => {
    changeTeamMember.mockResolvedValue(saved([members[0]]));
    const { onMembersChange, onTeamUpdated } = setup("Team A");
    fireEvent.click(screen.getByLabelText("Remove Bob"));
    expect(
      screen.getByText("Remove Bob from Team A? This changes the team for future plans."),
    ).toBeTruthy();
    expect(changeTeamMember).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(onMembersChange).toHaveBeenCalled());
    expect(changeTeamMember).toHaveBeenCalledWith("Team A", "remove", "E2", "");
    expect(onMembersChange.mock.calls[0][0].map((m: { employee: string }) => m.employee)).toEqual(["E1"]);
    expect(onTeamUpdated).toHaveBeenCalled();
  });

  it("Cancel changes nothing", () => {
    const { onMembersChange } = setup("Team A");
    fireEvent.click(screen.getByLabelText("Remove Bob"));
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(changeTeamMember).not.toHaveBeenCalled();
    expect(onMembersChange).not.toHaveBeenCalled();
  });

  it("a refusal keeps the roster and shows the reason", async () => {
    changeTeamMember.mockRejectedValue(new Error("A spray team needs at least one member."));
    const { onMembersChange } = setup("Team A");
    fireEvent.click(screen.getByLabelText("Remove Bob"));
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/at least one member/);
    expect(onMembersChange).not.toHaveBeenCalled();
  });

  it("adding persists without a confirmation", async () => {
    searchEmployees.mockResolvedValue([
      { employee: "E3", employee_name: "Cy", designation: null, department: null, company: null, image: null },
    ]);
    changeTeamMember.mockResolvedValue(
      saved([...members, { employee: "E3", employee_name: "Cy", role: "" }]),
    );
    const { onMembersChange } = setup("Team A");
    fireEvent.click(screen.getByText("Add member"));
    fireEvent.click(await screen.findByText("Cy"));
    await waitFor(() => expect(onMembersChange).toHaveBeenCalled());
    expect(changeTeamMember).toHaveBeenCalledWith("Team A", "add", "E3", "");
  });

  it("with no team picked, edits stay plan-only and never ask or call the server", () => {
    const { onMembersChange } = setup("");
    expect(screen.queryByText(/for future plans too/)).toBeNull();
    fireEvent.click(screen.getByLabelText("Remove Bob"));
    expect(changeTeamMember).not.toHaveBeenCalled();
    expect(onMembersChange).toHaveBeenCalledTimes(1);
  });
});
