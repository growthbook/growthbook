import type { ComponentProps } from "react";
import {
  PiFunnel,
  PiMinusSquare,
  PiPencilSimple,
  PiPlusSquare,
} from "react-icons/pi";
import type { IconType } from "react-icons";
import AssistantRail, {
  AssistantMessages,
  type AssistantMessagesProps,
} from "@/enterprise/components/AIChat/AssistantRail";
import type { AssistantAdapter } from "@/enterprise/components/AIChat/assistantSteps";
import {
  BuilderChange,
  builderChanges,
  builderSteps,
  isBuilderWrite,
} from "./dashboardBuilderSteps";

// Its own name, apart from the app-wide AI Assistant.
export const BUILDER_NAME = "AI Dashboard Builder";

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
  props: Omit<AssistantMessagesProps, "name" | "adapter">,
) {
  return <AssistantMessages name={BUILDER_NAME} adapter={ADAPTER} {...props} />;
}

export default function DashboardBuilderRail({
  datasourceName,
  ...props
}: Omit<
  ComponentProps<typeof AssistantRail>,
  "name" | "adapter" | "placeholder" | "hint" | "empty"
> & { datasourceName: string }) {
  return (
    <AssistantRail
      name={BUILDER_NAME}
      adapter={ADAPTER}
      // One input: the assistant answers a question and edits only when asked to.
      placeholder="Ask about your data, or describe a change…"
      hint="Edits stay in the draft until you publish."
      empty={`I can see your metrics and fact tables${
        datasourceName ? ` in ${datasourceName}` : ""
      }. Ask about this dashboard, or tell me what to change.`}
      {...props}
    />
  );
}
