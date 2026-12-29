import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PrerequisiteStatesCols } from "@/components/Features/PrerequisiteStatesCols";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import Text from "@/ui/Text";
import { PrerequisiteStateResult } from "@/hooks/usePrerequisiteStates";

interface Props {
  prereqStates: Record<string, PrerequisiteStateResult> | null;
  environments: string[];
  loading?: boolean;
}

export default function PrerequisiteStatesRow({
  prereqStates,
  environments,
  loading = false,
}: Props) {
  const [open, setOpen] = useState(false);

  return (
    <Box>
      <CollapseTrigger open={open} onOpenChange={setOpen} caret="start" flush>
        <Text color="text-mid">States by environment</Text>
      </CollapseTrigger>
      <Collapse open={open} duration={150}>
        <Flex wrap="wrap" gapX="4" gapY="1" mt="1">
          <PrerequisiteStatesCols
            prereqStates={prereqStates ?? undefined}
            envs={environments}
            loading={loading}
            compact
            named
          />
        </Flex>
      </Collapse>
    </Box>
  );
}
