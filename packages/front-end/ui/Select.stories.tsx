import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import { Select, SelectItem, SelectSeparator } from "./Select";
import Text from "./Text";

const ITEMS = (
  <>
    <SelectItem value="apple">Apple</SelectItem>
    <SelectItem value="carrot">Carrot</SelectItem>
    <SelectSeparator />
    <SelectItem value="apple-pie">Apple Pie</SelectItem>
    <SelectItem value="carrot-cake">Carrot Cake</SelectItem>
  </>
);

export default function SelectStories() {
  const [selectValue, setSelectValue] = useState("carrot");

  return (
    <Flex direction="column" gap="3" maxWidth="300px">
      <Select
        label="Size sm"
        size="sm"
        defaultValue="carrot"
        value={selectValue}
        setValue={setSelectValue}
      >
        {ITEMS}
      </Select>
      <Select
        label="Size md (default)"
        defaultValue="carrot"
        value={selectValue}
        setValue={setSelectValue}
      >
        {ITEMS}
      </Select>
      <Select
        label="Size lg"
        size="lg"
        defaultValue="carrot"
        value={selectValue}
        setValue={setSelectValue}
      >
        {ITEMS}
      </Select>
      <Select
        label="With error"
        defaultValue="carrot"
        value={selectValue}
        setValue={setSelectValue}
        error="This is an error message"
      >
        {ITEMS}
      </Select>
      <Select
        label="Disabled"
        defaultValue="carrot"
        value={selectValue}
        setValue={setSelectValue}
        disabled
      >
        {ITEMS}
      </Select>
      <Select
        label="Shorter text when closed"
        value={selectValue}
        setValue={setSelectValue}
        valueLabel={selectValue === "carrot" ? "Carrot" : undefined}
      >
        <SelectItem value="apple">Apple</SelectItem>
        <SelectItem value="carrot" textValue="Carrot, a root vegetable">
          <Flex align="center" gap="2">
            Carrot
            <Text size="sm" color="text-low">
              A root vegetable
            </Text>
          </Flex>
        </SelectItem>
      </Select>
      <Flex align="center" gap="3">
        <Text as="label" htmlFor="select-story-external" weight="semibold">
          External label
        </Text>
        <Select
          id="select-story-external"
          value={selectValue}
          setValue={setSelectValue}
        >
          {ITEMS}
        </Select>
      </Flex>
    </Flex>
  );
}
