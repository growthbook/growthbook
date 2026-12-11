import { Flex } from "@radix-ui/themes";
import { RefObject, useRef, useState } from "react";
import Drawer, { Side, Size, useDrawerContext } from "@/ui/Drawer";
import Button from "../Button";
import Checkbox from "../Checkbox";
import { Select, SelectItem } from "../Select";
import TextField from "../TextField";

const SIDES: Side[] = ["right", "left", "top", "bottom"];
const SIZES: Size[] = ["sm", "md", "lg", "xl", "full"];

// Shows the error slot: Drawer.Body renders whatever setError is given.
function FailingSave({
  buttonRef,
}: {
  buttonRef: RefObject<HTMLButtonElement>;
}) {
  const { setError } = useDrawerContext();
  return (
    <Button
      ref={buttonRef}
      setError={setError}
      onClick={async () => {
        throw new Error("This is a test error");
      }}
    >
      Save
    </Button>
  );
}

export default function DrawerStories() {
  const [side, setSide] = useState<Side | null>(null);
  const [size, setSize] = useState<Size>("md");
  const [scrolling, setScrolling] = useState(false);
  const [dismissible, setDismissible] = useState(true);
  const [showCloseButton, setShowCloseButton] = useState(true);
  const [headerDescription, setHeaderDescription] = useState(true);
  const [standaloneDescription, setStandaloneDescription] = useState(false);
  const [focusSave, setFocusSave] = useState(false);
  const saveRef = useRef<HTMLButtonElement>(null);
  const close = () => setSide(null);
  const hasDescription = headerDescription || standaloneDescription;

  return (
    <>
      <Drawer.Root
        open={!!side}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        side={side ?? "right"}
        size={size}
        dismissible={dismissible}
        hasDescription={hasDescription}
        onOpenAutoFocus={
          focusSave
            ? (e) => {
                e.preventDefault();
                saveRef.current?.focus();
              }
            : undefined
        }
        trackingEventModalType=""
      >
        <Drawer.Header
          showCloseButton={showCloseButton}
          description={
            headerDescription
              ? `Slides in from the ${side ?? "right"} at size ${size}`
              : undefined
          }
        >
          <Drawer.Title>GrowthBook Drawer</Drawer.Title>
        </Drawer.Header>
        {standaloneDescription ? (
          <Drawer.Description>
            A description placed below the header, for drawers whose header has
            none of its own.
          </Drawer.Description>
        ) : null}
        <Drawer.Body>
          <Flex direction="column" gap="5">
            <TextField
              label="Experiment name"
              placeholder="e.g. Homepage CTA test"
            />
            <TextField
              label="Hypothesis"
              placeholder="If we change X, we expect Y because Z"
            />
            {scrolling
              ? Array.from({ length: 20 }).map((_, i) => (
                  <TextField
                    key={i}
                    label={`Additional field ${i + 1}`}
                    placeholder="Extra content to demonstrate the scrollbar"
                  />
                ))
              : null}
          </Flex>
        </Drawer.Body>
        <Drawer.Footer>
          <Drawer.Close>
            <Button variant="ghost" onClick={close}>
              Cancel
            </Button>
          </Drawer.Close>
          <FailingSave buttonRef={saveRef} />
        </Drawer.Footer>
      </Drawer.Root>

      <Flex direction="column" gap="4">
        <Flex gap="4" align="end" wrap="wrap">
          <Select
            label="Size"
            value={size}
            setValue={(v) => setSize(v as Size)}
          >
            {SIZES.map((s) => (
              <SelectItem key={s} value={s}>
                {s}
              </SelectItem>
            ))}
          </Select>
          <Checkbox
            label="Scrolling content"
            value={scrolling}
            setValue={setScrolling}
          />
          <Checkbox
            label="Dismissible (Escape and click outside)"
            value={dismissible}
            setValue={setDismissible}
          />
          <Checkbox
            label="Corner close button"
            value={showCloseButton}
            setValue={setShowCloseButton}
          />
          <Checkbox
            label="Description in the header"
            value={headerDescription}
            setValue={setHeaderDescription}
          />
          <Checkbox
            label="Standalone Drawer.Description"
            value={standaloneDescription}
            setValue={setStandaloneDescription}
          />
          <Checkbox
            label="Focus Save on open (custom onOpenAutoFocus)"
            value={focusSave}
            setValue={setFocusSave}
          />
        </Flex>
        <Flex gap="3" wrap="wrap">
          {SIDES.map((s) => (
            <Button key={s} variant="outline" onClick={() => setSide(s)}>
              {`Open from the ${s}`}
            </Button>
          ))}
        </Flex>
      </Flex>
    </>
  );
}
