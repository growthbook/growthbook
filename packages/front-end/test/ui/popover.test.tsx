import { fireEvent, render, screen } from "@testing-library/react";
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
