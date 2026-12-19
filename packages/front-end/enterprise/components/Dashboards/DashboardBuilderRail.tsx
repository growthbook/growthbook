import { Flex } from "@radix-ui/themes";
import type { ComponentProps, MouseEvent } from "react";
import {
  PiChartBar,
  PiFunnel,
  PiMinusSquare,
  PiPencilSimple,
  PiPlusSquare,
} from "react-icons/pi";
import type { IconType } from "react-icons";
import Text from "@/ui/Text";
import AssistantRail, {
  AssistantMessages,
  type AssistantMessagesProps,
} from "@/enterprise/components/AIChat/AssistantRail";
import type { AssistantAdapter } from "@/enterprise/components/AIChat/assistantSteps";
import { UserBubble } from "@/enterprise/components/AIChat/AIChatPrimitives";
import {
  BuilderChange,
  builderChanges,
  builderSteps,
  isBuilderWrite,
} from "./dashboardBuilderSteps";
import styles from "./DashboardBuilder.module.scss";

// Replies link to a block as #block-<id>; scroll to it and flash it.
function showLinkedBlock(e: MouseEvent<HTMLElement>) {
  const id = (e.target as HTMLElement)
    .closest("a")
    ?.getAttribute("href")
    ?.match(/^#block-(.+)$/)?.[1];
  if (!id) return;
  e.preventDefault();
  const el = document.querySelector(`[data-block-id="${CSS.escape(id)}"]`);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  el.classList.add(styles.highlight);
  setTimeout(() => el.classList.remove(styles.highlight), 1500);
}

// Its own name, apart from the app-wide AI Assistant.
export const BUILDER_NAME = "AI Dashboard Builder";
// The same assistant on a dashboard: answers, filters and edits it.
export const ASK_AI_NAME = "Ask AI";

export type BlockRef = { id: string; title: string };

// A message about one block opens with a link to it; the rail shows that link as a chip.
export function blockRefMessage(
  block: BlockRef,
  text: string,
  fromComment = false,
) {
  return `[${block.title}](#block-${block.id})${fromComment ? " · from comment" : ""}\n\n${text}`;
}
const BLOCK_REF =
  /^\[(.*)\]\(#block-([^)\s]+)\)( · from comment)?\n\n([\s\S]*)$/;

// A message about a block: its chip above the bubble. Others get the plain bubble.
function blockMessage(text: string) {
  const ref = text.match(BLOCK_REF);
  if (!ref) return null;
  return (
    <Flex direction="column" align="end" gap="1">
      {/* The rail's click handler scrolls to the block and flashes it. */}
      <a href={`#block-${ref[2]}`} className={styles.blockChip}>
        <PiChartBar color="var(--slate-10)" />
        <span className={styles.blockChipTitle}>{ref[1]}</span>
        {ref[3] ? <Text color="text-low">· from comment</Text> : null}
      </a>
      <UserBubble>
        <Text size="md">{ref[4]}</Text>
      </UserBubble>
    </Flex>
  );
}

const CHANGE_ICONS: Record<BuilderChange["kind"], IconType> = {
  added: PiPlusSquare,
  updated: PiPencilSimple,
  renamed: PiPencilSimple,
  removed: PiMinusSquare,
  filtered: PiFunnel,
};

const ADAPTER: AssistantAdapter = {
  steps: builderSteps,
  changes: (calls) =>
    builderChanges(calls).map(({ kind, text }) => ({
      icon: CHANGE_ICONS[kind],
      text,
    })),
  isWrite: isBuilderWrite,
  subject: "dashboard",
};

export function DashboardBuilderMessages(
  props: Omit<AssistantMessagesProps, "name" | "adapter" | "userMessage">,
) {
  return (
    <AssistantMessages
      name={BUILDER_NAME}
      adapter={ADAPTER}
      userMessage={blockMessage}
      {...props}
    />
  );
}

export default function DashboardBuilderRail({
  datasourceName,
  name = ASK_AI_NAME,
  hint = "Edits stay in the draft until you publish.",
  empty,
  ...props
}: Omit<
  ComponentProps<typeof AssistantRail>,
  | "name"
  | "adapter"
  | "placeholder"
  | "hint"
  | "empty"
  | "userMessage"
  | "onClick"
> & {
  datasourceName: string;
  name?: string;
  hint?: string;
  empty?: string;
}) {
  return (
    <AssistantRail
      name={name}
      adapter={ADAPTER}
      // One input: the assistant answers a question and edits only when asked to.
      placeholder="Ask about your data, or describe a change…"
      hint={hint}
      userMessage={blockMessage}
      onClick={showLinkedBlock}
      empty={
        empty ??
        `I can see your metrics and fact tables${
          datasourceName ? ` in ${datasourceName}` : ""
        }. Ask about this dashboard, or tell me what to change.`
      }
      {...props}
    />
  );
}
