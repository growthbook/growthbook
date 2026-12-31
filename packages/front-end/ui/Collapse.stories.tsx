import { useState } from "react";
import { Flex, Text } from "@radix-ui/themes";
import Collapse, { CollapseTrigger } from "./Collapse";
import Frame from "./Frame";

export default function CollapseStories() {
  const [closed, setClosed] = useState(false);
  const [opened, setOpened] = useState(true);
  const [after, setAfter] = useState(true);
  const [flush, setFlush] = useState(false);
  const [fill, setFill] = useState(false);
  return (
    <Flex direction="column" gap="4">
      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Closed, caret at the end
        </Text>
        <CollapseTrigger open={closed} onOpenChange={setClosed}>
          <Text weight="medium">Advanced</Text>
        </CollapseTrigger>
        <Collapse open={closed}>
          <Text as="p">Mounted the first time it opens.</Text>
        </Collapse>
      </Flex>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Open, caret at the start
        </Text>
        <CollapseTrigger open={opened} onOpenChange={setOpened} caret="start">
          <Text weight="medium">Details</Text>
        </CollapseTrigger>
        <Collapse open={opened}>
          <Text as="p">Slides shut, and its contents leave the tab order.</Text>
        </Collapse>
      </Flex>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Open, caret after the label
        </Text>
        <CollapseTrigger open={after} onOpenChange={setAfter} caret="after">
          <Text weight="medium">Details</Text>
        </CollapseTrigger>
        <Collapse open={after}>
          <Text as="p">Close to the words it opens.</Text>
        </Collapse>
      </Flex>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Flush, with text right under the trigger
        </Text>
        <div>
          <CollapseTrigger
            open={flush}
            onOpenChange={setFlush}
            caret="start"
            flush
          >
            <Text weight="medium">Details</Text>
          </CollapseTrigger>
          <Text as="p" color="gray">
            The hover tint stops short of this line.
          </Text>
        </div>
        <Collapse open={flush}>
          <Text as="p">Opens below the description.</Text>
        </Collapse>
      </Flex>

      <Flex direction="column" gap="2">
        <Text size="2" weight="bold">
          Fill, edge to edge in a Frame
        </Text>
        <Frame px="0" py="0">
          <CollapseTrigger
            open={fill}
            onOpenChange={setFill}
            caret="start"
            fill
          >
            <Text weight="medium">Dismissed (2)</Text>
          </CollapseTrigger>
          <Collapse open={fill}>
            <Text as="p">The whole strip highlights and clicks.</Text>
          </Collapse>
        </Frame>
      </Flex>
    </Flex>
  );
}
