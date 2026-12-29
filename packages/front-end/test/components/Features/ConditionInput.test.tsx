import React from "react";
import { render, screen, waitFor, fireEvent } from "@testing-library/react";
import { describe, it, beforeEach, vi, expect } from "vitest";
import { TooltipProvider } from "@radix-ui/react-tooltip";
import ConditionInput from "@/components/Features/ConditionInput";
import { useDefinitions } from "@/services/DefinitionsContext";
import useOrgSettings from "@/hooks/useOrgSettings";
import { RadixTheme } from "@/services/RadixTheme";

vi.mock("@/services/DefinitionsContext", () => ({
  useDefinitions: vi.fn(),
}));

vi.mock("@/hooks/useOrgSettings");

vi.mock("@/hooks/useSDKConnections", () => ({
  default: vi.fn(() => ({ data: { connections: [] } })),
}));

describe("ConditionInput", () => {
  const mockOnChange = vi.fn();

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
          property: "user_id",
          datatype: "string",
          hashAttribute: true,
          archived: false,
          projects: [],
        },
        {
          property: "version",
          datatype: "string",
          format: "version",
          archived: false,
          projects: [],
        },
      ],
    });
  });

  it("properly handles operator update when attribute changes", async () => {
    // Setup
    render(
      <RadixTheme>
        <TooltipProvider>
          <ConditionInput
            defaultValue="{}"
            onChange={mockOnChange}
            project=""
          />
        </TooltipProvider>
      </RadixTheme>,
    );
    await waitFor(() => {
      expect(screen.getByText("Target by Attributes")).toBeInTheDocument();
    });
    const addButton = screen.getByText("Add attribute targeting");
    fireEvent.click(addButton);
    await waitFor(() => {
      expect(screen.getByText("INCLUDE")).toBeInTheDocument();
    });

    // 0 is attribute, 1 is operator
    const comboboxes = screen.getAllByRole("combobox");

    // Not sure why click does not work, but this does
    // Select operator
    fireEvent.focus(comboboxes[1]);
    fireEvent.keyDown(comboboxes[1], { key: "ArrowDown", code: "ArrowDown" });
    await waitFor(() => {
      const option = screen.getByText("is greater than");
      fireEvent.click(option);
    });

    // Type value
    const valueInput = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(valueInput, { target: { value: "321" } });

    // Assert condition is correct
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      if (lastCall) {
        const outputCondition = JSON.parse(lastCall[0]);
        // Ensure it uses string comparison operator
        expect(outputCondition).toEqual({ user_id: { $gt: "321" } });
      }
    });

    // Update operator
    fireEvent.focus(comboboxes[1]);
    fireEvent.keyDown(comboboxes[1], { key: "ArrowDown", code: "ArrowDown" });
    await waitFor(() => {
      const option = screen.getByText("is less than or equal to");
      fireEvent.click(option);
    });

    // Assert condition is correct
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      if (lastCall) {
        const outputCondition = JSON.parse(lastCall[0]);
        // Ensure it uses string comparison operator
        expect(outputCondition).toEqual({ user_id: { $lte: "321" } });
      }
    });

    // Update attribute to a version string
    fireEvent.focus(comboboxes[0]);
    fireEvent.keyDown(comboboxes[0], { key: "ArrowDown", code: "ArrowDown" });
    await waitFor(() => {
      const option = screen.getByText("version");
      fireEvent.click(option);
    });

    // Assert condition is correct
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      if (lastCall) {
        const outputCondition = JSON.parse(lastCall[0]);
        // Ensure it uses string comparison operator
        expect(outputCondition).toEqual({ version: { $vlte: "321" } });
      }
    });

    // Update attribute back to a non-version string
    fireEvent.focus(comboboxes[0]);
    fireEvent.keyDown(comboboxes[0], { key: "ArrowDown", code: "ArrowDown" });
    await waitFor(() => {
      const option = screen.getAllByText("user_id")[0];
      fireEvent.click(option);
    });

    // Assert condition is correct
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      if (lastCall) {
        const outputCondition = JSON.parse(lastCall[0]);
        // Ensure it uses string comparison operator
        expect(outputCondition).toEqual({ user_id: { $lte: "321" } });
      }
    });
  });

  it("properly handles equal operator update when attribute changes", async () => {
    // Setup
    render(
      <RadixTheme>
        <TooltipProvider>
          <ConditionInput
            defaultValue="{}"
            onChange={mockOnChange}
            project=""
          />
        </TooltipProvider>
      </RadixTheme>,
    );
    await waitFor(() => {
      expect(screen.getByText("Target by Attributes")).toBeInTheDocument();
    });
    const addButton = screen.getByText("Add attribute targeting");
    fireEvent.click(addButton);
    await waitFor(() => {
      expect(screen.getByText("INCLUDE")).toBeInTheDocument();
    });

    // 0 is attribute, 1 is operator
    const comboboxes = screen.getAllByRole("combobox");

    // Not sure why click does not work, but this does
    // Select operator
    fireEvent.focus(comboboxes[1]);
    fireEvent.keyDown(comboboxes[1], { key: "ArrowDown", code: "ArrowDown" });
    await waitFor(async () => {
      const option = await screen.findByRole("option", { name: /is equal to/ });
      fireEvent.click(option);
    });

    // Type value
    const valueInput = screen.getByRole("textbox") as HTMLInputElement;
    fireEvent.change(valueInput, { target: { value: "321" } });

    // Assert condition is correct
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      if (lastCall) {
        const outputCondition = JSON.parse(lastCall[0]);
        // Ensure it uses string comparison operator
        expect(outputCondition).toEqual({ user_id: "321" });
      }
    });

    // Update attribute to a version string
    fireEvent.focus(comboboxes[0]);
    fireEvent.keyDown(comboboxes[0], { key: "ArrowDown", code: "ArrowDown" });
    await waitFor(() => {
      const option = screen.getByText("version");
      fireEvent.click(option);
    });

    // Assert condition is correct
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      if (lastCall) {
        const outputCondition = JSON.parse(lastCall[0]);
        // Ensure it uses string comparison operator
        expect(outputCondition).toEqual({ version: { $veq: "321" } });
      }
    });

    // Update attribute back to a non-version string
    fireEvent.focus(comboboxes[0]);
    fireEvent.keyDown(comboboxes[0], { key: "ArrowDown", code: "ArrowDown" });
    await waitFor(() => {
      const option = screen.getAllByText("user_id")[0];
      fireEvent.click(option);
    });

    // Assert condition is correct
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      if (lastCall) {
        const outputCondition = JSON.parse(lastCall[0]);
        // Ensure it uses string comparison operator
        expect(outputCondition).toEqual({ user_id: "321" });
      }
    });
  });

  it("adds a new OR condition when the + OR button is clicked", async () => {
    // Setup
    const { container } = render(
      <RadixTheme>
        <TooltipProvider>
          <ConditionInput
            defaultValue="{}"
            onChange={mockOnChange}
            project=""
          />
        </TooltipProvider>
      </RadixTheme>,
    );
    await waitFor(() => {
      expect(screen.getByText("Target by Attributes")).toBeInTheDocument();
    });
    const addButton = screen.getByText("Add attribute targeting");
    fireEvent.click(addButton);
    await waitFor(() => {
      expect(screen.getByText("INCLUDE")).toBeInTheDocument();
    });

    // Click the + OR button
    const addOrButton = container.querySelector(".or-button") as Element;
    expect(addOrButton).toBeDefined();
    fireEvent.click(addOrButton);

    // Assert condition is correct
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      if (lastCall) {
        const outputCondition = JSON.parse(lastCall[0]);
        // Ensure it uses string comparison operator
        expect(outputCondition).toEqual({
          $or: [{ user_id: "" }, { user_id: "" }],
        });
      }
    });
  });

  it("shows tooltip with 'Type' and 'Identifier' when attribute dropdown is opened and option is hovered", async () => {
    render(
      <RadixTheme>
        <TooltipProvider>
          <ConditionInput
            defaultValue="{}"
            onChange={mockOnChange}
            project=""
          />
        </TooltipProvider>
      </RadixTheme>,
    );
    await waitFor(() => {
      expect(screen.getByText("Target by Attributes")).toBeInTheDocument();
    });
    const addButton = screen.getByText("Add attribute targeting");
    fireEvent.click(addButton);
    await waitFor(() => {
      expect(screen.getByText("INCLUDE")).toBeInTheDocument();
    });

    const comboboxes = screen.getAllByRole("combobox");
    const attributeCombobox = comboboxes[0];

    fireEvent.focus(attributeCombobox);
    fireEvent.keyDown(attributeCombobox, {
      key: "ArrowDown",
      code: "ArrowDown",
    });

    await waitFor(() => {
      expect(screen.getByRole("listbox")).toBeInTheDocument();
    });

    // "user_id" appears in both the option label and the tooltip title; target the option
    const userIdOptions = screen.getAllByText("user_id");
    fireEvent.mouseEnter(userIdOptions[0]);

    await waitFor(() => {
      expect(screen.getByText("Type:")).toBeInTheDocument();
      expect(screen.getByText("Identifier")).toBeInTheDocument();
    });
  });

  it("supports multi-value includes any/none filters and case-insensitivity on string[] attributes", async () => {
    vi.mocked(useOrgSettings).mockReturnValue({
      attributeSchema: [
        {
          property: "tags",
          datatype: "string[]",
          archived: false,
          projects: [],
        },
      ],
    });

    render(
      <RadixTheme>
        <TooltipProvider>
          <ConditionInput
            defaultValue="{}"
            onChange={mockOnChange}
            project=""
          />
        </TooltipProvider>
      </RadixTheme>,
    );

    fireEvent.click(await screen.findByText("Add attribute targeting"));
    await waitFor(() => {
      expect(screen.getByText("INCLUDE")).toBeInTheDocument();
    });

    // Adding an array attribute first should seed $includes rather than $eq
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      expect(JSON.parse(lastCall[0])).toEqual({
        tags: { $elemMatch: { $eq: "" } },
      });
    });

    const comboboxes = screen.getAllByRole("combobox");
    fireEvent.focus(comboboxes[1]);
    fireEvent.keyDown(comboboxes[1], { key: "ArrowDown", code: "ArrowDown" });
    fireEvent.click(
      await screen.findByRole("option", { name: "includes any of" }),
    );

    const arrayInput = screen.getAllByRole("combobox")[2];
    fireEvent.change(arrayInput, { target: { value: "value_1" } });
    fireEvent.keyDown(arrayInput, { key: "Enter", code: "Enter" });
    fireEvent.change(arrayInput, { target: { value: "value_2" } });
    fireEvent.keyDown(arrayInput, { key: "Enter", code: "Enter" });

    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      expect(JSON.parse(lastCall[0])).toEqual({
        tags: { $in: ["value_1", "value_2"] },
      });
    });

    // Toggle case-insensitive on ($ini)
    fireEvent.click(
      screen.getByRole("button", { name: "Case insensitive: OFF" }),
    );
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      expect(JSON.parse(lastCall[0])).toEqual({
        tags: { $ini: ["value_1", "value_2"] },
      });
    });

    // Switch to includes none of while preserving case-insensitivity ($nini)
    fireEvent.focus(comboboxes[1]);
    fireEvent.keyDown(comboboxes[1], { key: "ArrowDown", code: "ArrowDown" });
    fireEvent.click(
      await screen.findByRole("option", { name: "includes none of" }),
    );
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      expect(JSON.parse(lastCall[0])).toEqual({
        tags: { $nini: ["value_1", "value_2"] },
      });
    });

    // Toggle case-insensitive off ($nin)
    fireEvent.click(
      screen.getByRole("button", { name: "Case insensitive: ON" }),
    );
    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      expect(JSON.parse(lastCall[0])).toEqual({
        tags: { $nin: ["value_1", "value_2"] },
      });
    });
  });

  it("coerces multi-value filters to numbers on number[] and hides case-insensitive toggle", async () => {
    vi.mocked(useOrgSettings).mockReturnValue({
      attributeSchema: [
        {
          property: "scores",
          datatype: "number[]",
          archived: false,
          projects: [],
        },
      ],
    });

    render(
      <RadixTheme>
        <TooltipProvider>
          <ConditionInput
            defaultValue="{}"
            onChange={mockOnChange}
            project=""
          />
        </TooltipProvider>
      </RadixTheme>,
    );

    fireEvent.click(await screen.findByText("Add attribute targeting"));
    await waitFor(() => {
      expect(screen.getByText("INCLUDE")).toBeInTheDocument();
    });

    const comboboxes = screen.getAllByRole("combobox");
    fireEvent.focus(comboboxes[1]);
    fireEvent.keyDown(comboboxes[1], { key: "ArrowDown", code: "ArrowDown" });
    fireEvent.click(
      await screen.findByRole("option", { name: "includes any of" }),
    );

    expect(
      screen.queryByRole("button", { name: /Case insensitive/ }),
    ).not.toBeInTheDocument();

    const arrayInput = screen.getAllByRole("combobox")[2];
    fireEvent.change(arrayInput, { target: { value: "10" } });
    fireEvent.keyDown(arrayInput, { key: "Enter", code: "Enter" });
    fireEvent.change(arrayInput, { target: { value: "25" } });
    fireEvent.keyDown(arrayInput, { key: "Enter", code: "Enter" });

    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      expect(JSON.parse(lastCall[0])).toEqual({
        scores: { $in: [10, 25] },
      });
    });
  });

  it("supports multi-value filters on secureString[] without case-insensitive toggle", async () => {
    vi.mocked(useOrgSettings).mockReturnValue({
      attributeSchema: [
        {
          property: "secret_tags",
          datatype: "secureString[]",
          archived: false,
          projects: [],
        },
      ],
    });

    render(
      <RadixTheme>
        <TooltipProvider>
          <ConditionInput
            defaultValue="{}"
            onChange={mockOnChange}
            project=""
          />
        </TooltipProvider>
      </RadixTheme>,
    );

    fireEvent.click(await screen.findByText("Add attribute targeting"));
    await waitFor(() => {
      expect(screen.getByText("INCLUDE")).toBeInTheDocument();
    });

    const comboboxes = screen.getAllByRole("combobox");
    fireEvent.focus(comboboxes[1]);
    fireEvent.keyDown(comboboxes[1], { key: "ArrowDown", code: "ArrowDown" });
    fireEvent.click(
      await screen.findByRole("option", { name: "includes any of" }),
    );

    expect(
      screen.queryByRole("button", { name: /Case insensitive/ }),
    ).not.toBeInTheDocument();

    const arrayInput = screen.getAllByRole("combobox")[2];
    fireEvent.change(arrayInput, { target: { value: "secret_a" } });
    fireEvent.keyDown(arrayInput, { key: "Enter", code: "Enter" });
    fireEvent.change(arrayInput, { target: { value: "secret_b" } });
    fireEvent.keyDown(arrayInput, { key: "Enter", code: "Enter" });

    await waitFor(() => {
      const lastCall =
        mockOnChange.mock.calls[mockOnChange.mock.calls.length - 1];
      expect(JSON.parse(lastCall[0])).toEqual({
        secret_tags: { $in: ["secret_a", "secret_b"] },
      });
    });
  });

  it("loads saved multi-value array conditions in simple mode with trimmed token values", async () => {
    vi.mocked(useOrgSettings).mockReturnValue({
      attributeSchema: [
        {
          property: "tags",
          datatype: "string[]",
          archived: false,
          projects: [],
        },
      ],
    });

    render(
      <RadixTheme>
        <TooltipProvider>
          <ConditionInput
            defaultValue={JSON.stringify({
              tags: { $in: ["value_1", "value_2"] },
            })}
            onChange={mockOnChange}
            project=""
          />
        </TooltipProvider>
      </RadixTheme>,
    );

    expect(await screen.findByText("includes any of")).toBeInTheDocument();
    expect(
      screen.getByText("value_1", { normalizer: (s) => s }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("value_2", { normalizer: (s) => s }),
    ).toBeInTheDocument();
  });
});
