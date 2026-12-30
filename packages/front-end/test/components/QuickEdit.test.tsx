import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Theme } from "@radix-ui/themes";
import { QuickEditBlock, QuickEditRow } from "@/components/QuickEdit";

function click(element: Element, pointerType = "mouse") {
  fireEvent.pointerDown(element);
  fireEvent(
    element,
    Object.assign(new MouseEvent("click", { bubbles: true, detail: 1 }), {
      pointerType,
    }),
  );
}

function openPopover() {
  const popover = document.createElement("div");
  popover.setAttribute("data-radix-popper-content-wrapper", "");
  popover.innerHTML = '<div role="dialog" data-state="open"></div>';
  document.body.append(popover);
  return popover;
}

describe("QuickEditBlock", () => {
  const onEdit = vi.fn();
  const renderBlock = (blockedReason: string | null = null) =>
    render(
      <Theme>
        <QuickEditBlock
          label="Edit"
          onEdit={onEdit}
          blockedReason={blockedReason}
        >
          {(editButton) => (
            <>
              <span data-state="closed">Tooltip</span>
              <span>Text</span>
              <span data-quick-edit-skip="">Skipped</span>
              <span className="rt-ScrollAreaScrollbar">Scrollbar</span>
              <a href="#link">Link</a>
              {editButton}
            </>
          )}
        </QuickEditBlock>
      </Theme>,
    );

  afterEach(() => {
    onEdit.mockClear();
    vi.restoreAllMocks();
  });

  it.each([
    ["mouse", "Tooltip", 1],
    ["touch", "Tooltip", 0],
    ["touch", "Text", 1],
    ["mouse", "Skipped", 0],
    ["mouse", "Link", 0],
    ["mouse", "Scrollbar", 0],
  ])(
    "on a %s click of %s, opens the editor %i times",
    (pointerType, name, times) => {
      renderBlock();
      click(screen.getByText(name), pointerType);
      expect(onEdit).toHaveBeenCalledTimes(times);
    },
  );

  it("opens the editor once from its button", () => {
    renderBlock();
    click(screen.getByRole("button", { name: "Edit" }));
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("doesn't open the editor when the click selected text", () => {
    renderBlock();
    vi.spyOn(window, "getSelection").mockReturnValue({
      isCollapsed: false,
    } as Selection);
    click(screen.getByText("Text"));
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("doesn't open the editor while blocked", () => {
    renderBlock("Locked");
    click(screen.getByText("Text"));
    expect(onEdit).not.toHaveBeenCalled();
  });
});

describe("a click that closes a popover", () => {
  it.each(["block", "row"])("doesn't open a %s's editor", (kind) => {
    const onEdit = vi.fn();
    render(
      <Theme>
        {kind === "block" ? (
          <QuickEditBlock label="Edit" onEdit={onEdit}>
            {() => <span>Target</span>}
          </QuickEditBlock>
        ) : (
          <QuickEditRow label="Edit" onEdit={onEdit}>
            <span>Value</span>
          </QuickEditRow>
        )}
      </Theme>,
    );
    const target =
      kind === "block"
        ? screen.getByText("Target")
        : screen.getByRole("button");
    const popover = openPopover();
    click(target);
    expect(onEdit).not.toHaveBeenCalled();
    popover.remove();
    click(target);
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});
