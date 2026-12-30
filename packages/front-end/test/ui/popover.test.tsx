import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Popover } from "@/ui/Popover";
import Tooltip, { TooltipProvider } from "@/ui/Tooltip";

it("opens without triggering a tooltip inside it", async () => {
  render(
    <TooltipProvider>
      <Popover
        trigger={<button type="button">Open</button>}
        content={
          <Tooltip content="Explains the icon">
            <span tabIndex={0}>icon</span>
          </Tooltip>
        }
      />
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByText("Open"));
  expect(document.activeElement).toBe(await screen.findByRole("dialog"));
  expect(screen.queryByRole("tooltip")).toBeNull();
});

describe("a popover that opens on hover", () => {
  const open = async () => {
    render(
      <Popover
        openOnHover
        trigger={<button type="button">Name</button>}
        content="Details"
      />,
    );
    const trigger = screen.getByText("Name");
    fireEvent.mouseEnter(trigger);
    await screen.findByRole("dialog");
    return trigger;
  };
  const closed = async () => {
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // Focus is handed back just after it closes.
    await new Promise((r) => setTimeout(r, 20));
  };

  it("leaves focus alone when the pointer moves off", async () => {
    const trigger = await open();
    fireEvent.mouseLeave(trigger);
    await closed();
    expect(document.activeElement).not.toBe(trigger);
  });

  it("returns focus to its trigger on Escape", async () => {
    const trigger = await open();
    fireEvent.keyDown(document, { key: "Escape" });
    await closed();
    expect(document.activeElement).toBe(trigger);
  });
});
