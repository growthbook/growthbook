import React, { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import { describe, it, expect } from "vitest";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import { SDKAttributeSchema } from "shared/types/organization";
import ConditionDisplay, {
  operatorToText,
} from "@/components/Features/ConditionDisplay";
import { UserContext } from "@/services/UserContext";
import { RadixTheme } from "@/services/RadixTheme";

const attributeSchema: SDKAttributeSchema = [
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
];

const userContext = {
  settings: { attributeSchema },
  hasCommercialFeature: () => false,
} as unknown as ComponentProps<typeof UserContext.Provider>["value"];

function renderConditionDisplay(condition: string) {
  return render(
    <UserContext.Provider value={userContext}>
      <RadixTheme>
        <TooltipProvider>
          <ConditionDisplay condition={condition} />
        </TooltipProvider>
      </RadixTheme>
    </UserContext.Provider>,
  );
}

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
  it("renders array set operators using array phrasing", () => {
    renderConditionDisplay(
      JSON.stringify({
        tags: { $in: ["value_1", "value_2"] },
        scores: { $nin: [1, 2] },
      }),
    );

    expect(screen.getByText("includes any of")).toBeInTheDocument();
    expect(screen.getByText("includes none of")).toBeInTheDocument();
    expect(screen.getByText("value_1")).toBeInTheDocument();
    expect(screen.getByText("value_2")).toBeInTheDocument();
  });

  it("keeps scalar set operators using scalar phrasing", () => {
    renderConditionDisplay(
      JSON.stringify({
        country: { $in: ["US", "CA"] },
      }),
    );

    expect(screen.getByText("is any of")).toBeInTheDocument();
  });
});
