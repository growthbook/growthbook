import { ReactNode, useEffect } from "react";
import { render, screen } from "@testing-library/react";
import track from "@/services/track";
import Drawer from "@/ui/Drawer";
import Modal, { useModalContext } from "@/ui/Modal";
import ModalPaged from "@/ui/Modal/Patterns/ModalPaged";

vi.mock("@/services/track");

type Props = {
  open: boolean;
  type: string;
  props?: Record<string, string>;
  children?: ReactNode;
};

// Modal and Drawer share their tracking, so every case runs against both.
const dialogs = {
  Modal: ({ open, type, props, children }: Props) => (
    <Modal.Root
      open={open}
      onOpenChange={() => undefined}
      trackingEventModalType={type}
      trackingEventModalSource="test-page"
      allowlistedTrackingEventProps={props}
      hasDescription={false}
    >
      <Modal.Title>Dialog</Modal.Title>
      <Modal.Body>{children}</Modal.Body>
    </Modal.Root>
  ),
  Drawer: ({ open, type, props, children }: Props) => (
    <Drawer.Root
      open={open}
      onOpenChange={() => undefined}
      trackingEventModalType={type}
      trackingEventModalSource="test-page"
      allowlistedTrackingEventProps={props}
    >
      <Drawer.Header>
        <Drawer.Title>Dialog</Drawer.Title>
      </Drawer.Header>
      <Drawer.Body>{children}</Drawer.Body>
    </Drawer.Root>
  ),
};

function openEvents() {
  return vi
    .mocked(track)
    .mock.calls.filter(([name]) => name === "modal-open")
    .map(([, props]) => props as Record<string, unknown>);
}

describe.each(Object.entries(dialogs))("%s tracking", (_, Dialog) => {
  beforeEach(() => vi.mocked(track).mockClear());

  it("sends modal-open when it opens, not while it stays open", () => {
    const { rerender } = render(<Dialog open={false} type="power" />);
    expect(openEvents()).toHaveLength(0);

    rerender(<Dialog open type="power" props={{ step: "setup" }} />);
    // A new props object on every render must not count as a new open.
    rerender(<Dialog open type="power" props={{ step: "setup" }} />);

    expect(openEvents()).toEqual([
      expect.objectContaining({
        type: "power",
        source: "test-page",
        step: "setup",
      }),
    ]);
  });

  it("tracks a change of type while open as a new dialog", () => {
    const { rerender } = render(<Dialog open type="step-one" />);
    rerender(<Dialog open type="step-two" />);

    const [first, second] = openEvents();
    expect(second.type).toBe("step-two");
    expect(second.eventGroupUuid).not.toBe(first.eventGroupUuid);
  });

  it("sends nothing when tracking is turned off", () => {
    const { rerender } = render(<Dialog open={false} type="" />);
    rerender(<Dialog open type="" />);
    expect(track).not.toHaveBeenCalled();
  });
});

function FailOnMount() {
  const { setError } = useModalContext();
  useEffect(() => setError("Save failed"), [setError]);
  return null;
}

describe("Modal on close", () => {
  it("clears its error, so reopening starts clean", () => {
    const Dialog = dialogs.Modal;
    const { rerender } = render(
      <Dialog open type="">
        <FailOnMount />
      </Dialog>,
    );
    expect(screen.getByText("Save failed")).toBeInTheDocument();

    rerender(<Dialog open={false} type="" />);
    rerender(<Dialog open type="" />);
    expect(screen.queryByText("Save failed")).not.toBeInTheDocument();
  });
});

describe("Modal on open", () => {
  it("focuses the first field below the header", () => {
    // jsdom lays nothing out, so every field would count as hidden.
    const rects = vi
      .spyOn(HTMLElement.prototype, "getClientRects")
      .mockReturnValue({ length: 1 } as DOMRectList);
    render(
      <ModalPaged
        open
        close={() => undefined}
        header="Dialog"
        headerAction={<input aria-label="In the header" />}
        trackingEventModalType=""
        submit={() => undefined}
        pages={[
          {
            id: "only",
            label: "Only",
            content: <input aria-label="In the body" />,
          },
        ]}
      />,
    );
    expect(screen.getByLabelText("In the body")).toHaveFocus();
    rects.mockRestore();
  });
});
