import { render } from "@testing-library/react";
import { Theme } from "@radix-ui/themes";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";

describe("DropdownMenu", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("leaves no timer running after it unmounts", () => {
    const { unmount } = render(
      <Theme>
        <DropdownMenu trigger="Actions">
          <DropdownMenuItem>Edit</DropdownMenuItem>
        </DropdownMenu>
      </Theme>,
    );

    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});
