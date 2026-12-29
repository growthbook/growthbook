import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import StringArrayField from "./StringArrayField";

function BasicStory() {
  const [value, setValue] = useState<string[]>(["alpha", "beta"]);
  return (
    <StringArrayField
      label="Values"
      helpText="Separate values with Enter, Tab, a space or a comma"
      value={value}
      onChange={setValue}
    />
  );
}

function PatternStory() {
  const [value, setValue] = useState<string[]>(["42"]);
  return (
    <StringArrayField
      label="Pattern"
      helpText="Type a letter and press Enter to see it refused"
      value={value}
      onChange={setValue}
      pattern="^\d+$"
      patternMessage="Enter whole numbers only"
    />
  );
}

function DefaultPatternMessageStory() {
  const [value, setValue] = useState<string[]>([]);
  return (
    <StringArrayField
      label="Pattern, default message"
      value={value}
      onChange={setValue}
      pattern="^[a-z]+$"
    />
  );
}

function RawTextModeStory() {
  const [value, setValue] = useState<string[]>(["one", "two", "three"]);
  return (
    <StringArrayField
      label="Raw text mode"
      value={value}
      onChange={setValue}
      enableRawTextMode
    />
  );
}

function DisabledStory() {
  return (
    <StringArrayField
      label="Disabled"
      value={["alpha", "beta"]}
      onChange={() => {}}
      disabled
    />
  );
}

function AriaLabelStory() {
  const [value, setValue] = useState<string[]>(["alpha"]);
  return (
    <StringArrayField
      aria-label="Values without a visible label"
      value={value}
      onChange={setValue}
    />
  );
}

export default function StringArrayFieldStories() {
  return (
    <Flex direction="column" gap="4" maxWidth="420px">
      <BasicStory />
      <PatternStory />
      <DefaultPatternMessageStory />
      <RawTextModeStory />
      <DisabledStory />
      <AriaLabelStory />
    </Flex>
  );
}
