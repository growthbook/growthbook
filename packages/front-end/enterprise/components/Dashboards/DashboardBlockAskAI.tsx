import { Box, Flex, IconButton } from "@radix-ui/themes";
import {
  ComponentProps,
  createContext,
  forwardRef,
  useContext,
  useState,
} from "react";
import { PiSparkle } from "react-icons/pi";
import { TextField } from "@/ui/TextField";
import Button from "@/ui/Button";
import Tooltip from "@/ui/Tooltip";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import Heading from "@/ui/Heading";
import type { BlockRef } from "./DashboardBuilderRail";

// What blocks can do with the AI Assistant; null where there is none.
export interface DashboardAssistant {
  // What the page calls it.
  name: string;
  open: () => void;
  // Absent while a message cannot be sent, such as mid-reply.
  send?: (block: BlockRef, text: string) => void;
}
export const DashboardAssistantContext =
  createContext<DashboardAssistant | null>(null);

// Asks the assistant about this block: the question is sent with a link to it.
export function DashboardBlockAskAI({ blockId, blockTitle }: BlockProps) {
  const assistant = useContext(DashboardAssistantContext);
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  if (!assistant) return null;
  const send = assistant.send;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      triggerAsChild
      side="bottom"
      align="end"
      trigger={
        <BlockActionButton
          tip="Ask AI"
          aria-label={`Ask AI about ${blockTitle}`}
        >
          <PiSparkle />
        </BlockActionButton>
      }
      content={
        <Flex asChild direction="column" gap="4" width="360px">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!send || !question.trim()) return;
              send({ id: blockId, title: blockTitle }, question.trim());
              setQuestion("");
              setOpen(false);
            }}
          >
            <Flex align="center" gap="2">
              <PiSparkle color="var(--violet-11)" />
              <Box minWidth="0">
                <Heading as="h3" size="sm" mb="0">
                  <TruncatedText
                    text={`Ask About ${blockTitle}`}
                    weight="semibold"
                  />
                </Heading>
              </Box>
            </Flex>
            <TextField
              autoFocus
              label="Question"
              placeholder="e.g. Why did this drop last week?"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
            />
            <Flex align="center" justify="between" gap="3">
              <Text size="sm" color="text-low">
                {send
                  ? `The answer appears in ${assistant.name}.`
                  : `Wait for ${assistant.name} to finish its reply.`}
              </Text>
              <Button
                type="submit"
                size="sm"
                disabled={!send || !question.trim()}
              >
                Ask
              </Button>
            </Flex>
          </form>
        </Flex>
      }
    />
  );
}

type BlockProps = { blockId: string; blockTitle: string };

// A block's square icon button, named by its tooltip; passes on what a popover puts on its trigger.
export const BlockActionButton = forwardRef<
  HTMLButtonElement,
  { tip: string } & ComponentProps<typeof IconButton>
>(({ tip, ...props }, ref) => (
  <Tooltip content={tip}>
    <IconButton ref={ref} variant="ghost" size="1" {...props} />
  </Tooltip>
));
BlockActionButton.displayName = "BlockActionButton";
