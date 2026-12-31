import { render } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import type { ComponentProps } from "react";
import ApprovalStatusBand from "@/components/Reviews/ApprovalStatusBand";

const team = (name: string) => ({ id: `team_${name}`, name });
const asked = "One approval needed from Finance or Bob";
const text = (
  teamRules: ComponentProps<typeof ApprovalStatusBand>["teamRules"],
) =>
  render(
    <Theme>
      <ApprovalStatusBand
        phase="waiting"
        unmet={[]}
        todo={{ tone: "waiting", detail: asked }}
        teamRules={teamRules}
      />
    </Theme>,
  ).container.textContent;

describe("ApprovalStatusBand to-dos", () => {
  it("names only the required teams while one of their rules is unmet", () => {
    const shown = text([
      { teams: [team("Finance")], met: false },
      { teams: [team("Payments"), team("Platform")], met: true },
    ]);
    expect(shown).not.toContain(asked);
    expect(shown).toContain("Approval from Finance");
    expect(shown).toContain("Approval from Payments or Platform");
  });

  it("names everyone asked when no team is owed", () => {
    expect(text([])).toContain(asked);
    expect(text([{ teams: [team("Finance")], met: true }])).toContain(asked);
  });
});
