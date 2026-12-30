import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { Theme } from "@radix-ui/themes";
import { QuickEditBlock } from "@/components/Experiment/TabbedPage/QuickEditButton";

describe("QuickEditBlock", () => {
  it.each([
    ["mouse", "Tooltip", 1],
    ["touch", "Tooltip", 0],
    ["touch", "Text", 1],
    ["mouse", "Link", 0],
    ["mouse", "Scrollbar", 0],
  ])(
    "on a %s click of %s, opens the editor %i times",
    (pointerType, name, times) => {
      const onEdit = vi.fn();
      render(
        <Theme>
          <QuickEditBlock label="Edit" onEdit={onEdit}>
            {() => (
              <>
                <span data-state="closed">Tooltip</span>
                <span>Text</span>
                <span className="rt-ScrollAreaScrollbar">Scrollbar</span>
                <a href="#link">Link</a>
              </>
            )}
          </QuickEditBlock>
        </Theme>,
      );
      fireEvent.pointerDown(screen.getByText(name));
      fireEvent(
        screen.getByText(name),
        Object.assign(new MouseEvent("click", { bubbles: true }), {
          pointerType,
        }),
      );
      expect(onEdit).toHaveBeenCalledTimes(times);
    },
  );
});
