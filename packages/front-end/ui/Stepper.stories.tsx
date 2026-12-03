import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import Stepper from "@/ui/Stepper";

export default function StepperStories() {
  const [current, setCurrent] = useState(0);

  return (
    <Flex direction="column" gap="5">
      <Stepper
        current={current}
        onSelect={setCurrent}
        steps={[{ label: "Step 1" }, { label: "Step 2" }, { label: "Step 3" }]}
      />
      <Stepper
        current={0}
        onSelect={setCurrent}
        steps={[
          { label: "Reachable" },
          { label: "Blocked", disabled: true },
          { label: "Blocked", disabled: true },
        ]}
      />
    </Flex>
  );
}
