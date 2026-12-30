import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import { PiInfo } from "react-icons/pi";
import { docUrl } from "@/components/DocLink";
import Button from "./Button";
import Checkbox from "./Checkbox";
import Link from "./Link";
import Switch from "./Switch";
import Text from "./Text";
import Tooltip from "./Tooltip";

export default function TooltipStories() {
  const [checked, setChecked] = useState(false);
  const [on, setOn] = useState(false);
  return (
    <Flex direction="column" gap="4" align="start">
      <Text>
        On a touch screen a tap on the trigger opens the tooltip, and a second
        tap or a tap elsewhere closes it. A tap on an enabled button, link or
        field acts instead.
      </Text>
      <Flex gap="5" align="center" wrap="wrap">
        <Tooltip content="Shown on hover, focus, or a tap">
          <Flex align="center" gap="1">
            <Text>Info icon</Text>
            <PiInfo />
          </Flex>
        </Tooltip>
        <Tooltip content="Archived features can't be edited">
          <span>
            <Button disabled>Disabled, with a reason</Button>
          </span>
        </Tooltip>
        <Checkbox
          value={checked}
          setValue={setChecked}
          label={
            <Flex align="center" gap="1">
              In a label
              <Tooltip content="A tap here shows this instead of toggling">
                <span>
                  <PiInfo />
                </span>
              </Tooltip>
            </Flex>
          }
        />
        <Tooltip content="Opens the docs">
          <Link href={docUrl("home")}>A link, which a tap follows instead</Link>
        </Tooltip>
      </Flex>
      <Text>
        With keepTrigger, a control keeps its focus when its tooltip turns off,
        as this one does once the switch is on.
      </Text>
      <Tooltip content="Saves to a new draft" enabled={!on} keepTrigger>
        <span>
          <Switch value={on} onChange={setOn} label="Keeps its focus" />
        </span>
      </Tooltip>
    </Flex>
  );
}
