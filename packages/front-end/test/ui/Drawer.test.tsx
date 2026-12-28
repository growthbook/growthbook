import { render, screen } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import Drawer from "@/ui/Drawer";

function TestDrawer({
  headerDescription,
  standaloneDescription,
  onOpenAutoFocus,
}: {
  headerDescription?: string;
  standaloneDescription?: string;
  onOpenAutoFocus?: (e: Event) => void;
}) {
  return (
    <Drawer.Root
      open
      onOpenChange={() => undefined}
      trackingEventModalType=""
      onOpenAutoFocus={onOpenAutoFocus}
    >
      <Drawer.Header description={headerDescription}>
        <Drawer.Title>Power</Drawer.Title>
      </Drawer.Header>
      {standaloneDescription ? (
        <Drawer.Description>{standaloneDescription}</Drawer.Description>
      ) : null}
      <Drawer.Body>Content</Drawer.Body>
    </Drawer.Root>
  );
}

describe("Drawer descriptions", () => {
  it("links the description before focus enters the drawer", () => {
    let describedByAtFocus: string | null = null;
    render(
      <TestDrawer
        headerDescription="Pick a population"
        onOpenAutoFocus={(e) => {
          describedByAtFocus = (e.currentTarget as HTMLElement).getAttribute(
            "aria-describedby",
          );
        }}
      />,
    );
    expect(describedByAtFocus).toBe(screen.getByText("Pick a population").id);
  });

  it("is not described by anything when it has no description", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    render(<TestDrawer />);
    expect(screen.getByRole("dialog")).not.toHaveAttribute("aria-describedby");
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("follows descriptions as they come and go", () => {
    const { rerender } = render(
      <TestDrawer
        headerDescription="In the header"
        standaloneDescription="Below it"
      />,
    );
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-describedby")?.split(" ")).toEqual([
      screen.getByText("In the header").id,
      screen.getByText("Below it").id,
    ]);

    rerender(<TestDrawer standaloneDescription="Below it" />);
    expect(dialog).toHaveAttribute(
      "aria-describedby",
      screen.getByText("Below it").id,
    );

    rerender(<TestDrawer />);
    expect(dialog).not.toHaveAttribute("aria-describedby");
  });
});

describe("Drawer close button", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function mockPhone(matches: boolean) {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
  }

  function renderWithoutClose() {
    render(
      <Drawer.Root
        open
        onOpenChange={() => undefined}
        trackingEventModalType=""
      >
        <Drawer.Header showCloseButton={false}>
          <Drawer.Title>Power</Drawer.Title>
        </Drawer.Header>
        <Drawer.Body>Content</Drawer.Body>
      </Drawer.Root>,
    );
  }

  it("can be turned off on a wide screen", () => {
    mockPhone(false);
    renderWithoutClose();
    expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  });

  it("always shows on a phone", () => {
    mockPhone(true);
    renderWithoutClose();
    expect(screen.getByRole("button", { name: "Close" })).toBeTruthy();
  });
});
