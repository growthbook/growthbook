import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, it, beforeEach, vi, expect } from "vitest";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import ConditionDisplay, {
  operatorToText,
} from "@/components/Features/ConditionDisplay";
import { useDefinitions } from "@/services/DefinitionsContext";
import useOrgSettings from "@/hooks/useOrgSettings";
import { RadixTheme } from "@/services/RadixTheme";

vi.mock("@/services/DefinitionsContext", () => ({
  useDefinitions: vi.fn(),
}));

vi.mock("@/hooks/useOrgSettings");

describe("operatorToText", () => {
  it.each([
    ["$in", "includes any of"],
    ["$nin", "includes none of"],
    ["$ini", "includes any of (case insensitive)"],
    ["$nini", "includes none of (case insensitive)"],
  ])("formats %s for array attributes as %s", (operator, expected) => {
    expect(operatorToText({ operator, isArrayAttribute: true })).toBe(expected);
  });

  it.each([
    ["$in", "is any of"],
    ["$nin", "is none of"],
    ["$ini", "is any of (case insensitive)"],
    ["$nini", "is none of (case insensitive)"],
  ])("formats %s for scalar attributes as %s", (operator, expected) => {
    expect(operatorToText({ operator })).toBe(expected);
    expect(operatorToText({ operator, isArrayAttribute: false })).toBe(
      expected,
    );
  });
});

describe("ConditionDisplay", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // @ts-expect-error - partial mock
    vi.mocked(useDefinitions).mockReturnValue({
      savedGroups: [],
      getSavedGroupById: vi.fn(),
    });

    vi.mocked(useOrgSettings).mockReturnValue({
      attributeSchema: [
        {
          property: "country",
          datatype: "string",
          archived: false,
          projects: [],
        },
        {
          property: "tags",
          datatype: "string[]",
          archived: false,
          projects: [],
        },
        {
          property: "scores",
          datatype: "number[]",
          archived: false,
          projects: [],
        },
      ],
    });
  });

  it("renders array set operators using array phrasing", () => {
    render(
      <RadixTheme>
        <TooltipProvider>
          <ConditionDisplay
            condition={JSON.stringify({
              tags: { $in: ["value_1", "value_2"] },
              scores: { $nin: [1, 2] },
            })}
          />
        </TooltipProvider>
      </RadixTheme>,
    );

    expect(screen.getByText("includes any of")).toBeInTheDocument();
    expect(screen.getByText("includes none of")).toBeInTheDocument();
    expect(screen.getByText("value_1")).toBeInTheDocument();
    expect(screen.getByText("value_2")).toBeInTheDocument();
  });

  it("keeps scalar set operators using scalar phrasing", () => {
    render(
      <RadixTheme>
        <TooltipProvider>
          <ConditionDisplay
            condition={JSON.stringify({
              country: { $in: ["US", "CA"] },
            })}
          />
        </TooltipProvider>
      </RadixTheme>,
    );

    expect(screen.getByText("is any of")).toBeInTheDocument();
  });
});
