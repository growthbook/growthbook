import { fireEvent, render, screen } from "@testing-library/react";
import DraftChangesPopover from "@/components/Features/DraftChangesPopover";

function renderInRow(hoverless: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: hoverless && query === "(hover: none)",
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const onRowClick = vi.fn();
  render(
    <div onClick={onRowClick}>
      <DraftChangesPopover
        sections={[
          {
            title: "Environment",
            rows: [{ label: "staging", value: "off", text: "staging off" }],
          },
        ]}
      >
        mark
      </DraftChangesPopover>
    </div>,
  );
  fireEvent.click(screen.getByText("mark"));
  return onRowClick;
}

describe("DraftChangesPopover", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps a tap to itself where there's no hover", () => {
    expect(renderInRow(true)).not.toHaveBeenCalled();
  });

  it("lets a mouse click through to its row", () => {
    expect(renderInRow(false)).toHaveBeenCalledTimes(1);
  });
});
