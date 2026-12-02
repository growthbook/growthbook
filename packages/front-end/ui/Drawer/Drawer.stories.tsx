import { Flex, TextField } from "@radix-ui/themes";
import { useState } from "react";
import Drawer, { Side, Size, useDrawerContext } from "@/ui/Drawer";
import Button from "../Button";
import Checkbox from "../Checkbox";
import { Select, SelectItem } from "../Select";
import Text from "../Text";

const SIDES: Side[] = ["right", "left", "top", "bottom"];
const SIZES: Size[] = ["sm", "md", "lg", "xl", "full"];

// Shows the error slot: Drawer.Body renders whatever setError is given.
function FailingSave() {
  const { setError } = useDrawerContext();
  return (
    <Button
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
  const close = () => setSide(null);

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
        trackingEventModalType=""
      >
        <Drawer.Header>
          <Drawer.Title>GrowthBook Drawer</Drawer.Title>
        </Drawer.Header>
        <Drawer.Description>
          {`Slides in from the ${side ?? "right"} at size ${size}`}
        </Drawer.Description>
        <Drawer.Body>
          <Flex direction="column" gap="5">
            <Flex direction="column" gap="1">
              <Text weight="semibold">Experiment name</Text>
              <TextField.Root placeholder="e.g. Homepage CTA test" />
            </Flex>
            <Flex direction="column" gap="1">
              <Text weight="semibold">Hypothesis</Text>
              <TextField.Root placeholder="If we change X, we expect Y because Z" />
            </Flex>
            {scrolling
              ? Array.from({ length: 20 }).map((_, i) => (
                  <Flex key={i} direction="column" gap="1">
                    <Text weight="semibold">{`Additional field ${i + 1}`}</Text>
                    <TextField.Root placeholder="Extra content to demonstrate the scrollbar" />
                  </Flex>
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
          <FailingSave />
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
