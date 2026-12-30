import { render, screen } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import Tooltip, { TooltipProvider } from "@/ui/Tooltip";

const tree = (enabled: boolean) => (
  <Theme>
    <TooltipProvider>
      <Tooltip content="Why" enabled={enabled} keepTrigger>
        <button>Flip</button>
      </Tooltip>
    </TooltipProvider>
  </Theme>
);

describe("Tooltip", () => {
  it("keeps a kept trigger's focus, and shows nothing, once disabled", async () => {
    const { rerender } = render(tree(true));
    const button = screen.getByRole("button");
    button.focus();
    expect(await screen.findByRole("tooltip")).toBeTruthy();
    rerender(tree(false));
    expect(screen.getByRole("button")).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
