import type { ComponentProps } from "react";
import {
  PiChatText,
  PiFunnel,
  PiMinusSquare,
  PiPencilSimple,
  PiPlusSquare,
} from "react-icons/pi";
import type { IconType } from "react-icons";
import AssistantRail, {
  AssistantMessages,
  type AssistantMessagesProps,
  type AssistantMode,
} from "@/enterprise/components/AIChat/AssistantRail";
import type { AssistantAdapter } from "@/enterprise/components/AIChat/assistantSteps";
import {
  BuilderChange,
  builderChanges,
  builderSteps,
  isBuilderWrite,
} from "./dashboardBuilderSteps";

export type BuilderMode = "build" | "ask";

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

const MODES: AssistantMode<BuilderMode>[] = [
  {
    value: "build",
    label: "Edit",
    icon: PiPencilSimple,
    placeholder: "Describe a change to the dashboard…",
    hint: "Edits stay in the draft until you publish.",
  },
  {
    value: "ask",
    label: "Ask",
    icon: PiChatText,
    placeholder: "Ask about your data…",
    hint: "Ask never changes the dashboard.",
  },
];

export function DashboardBuilderMessages(
  props: Omit<AssistantMessagesProps, "name" | "adapter">,
) {
  return <AssistantMessages name={BUILDER_NAME} adapter={ADAPTER} {...props} />;
}

export default function DashboardBuilderRail({
  datasourceName,
  ...props
}: Omit<
  ComponentProps<typeof AssistantRail<BuilderMode>>,
  "name" | "adapter" | "modes" | "empty"
> & { datasourceName: string }) {
  return (
    <AssistantRail
      name={BUILDER_NAME}
      adapter={ADAPTER}
      modes={MODES}
      empty={`I can see your metrics and fact tables${
        datasourceName ? ` in ${datasourceName}` : ""
      }. Ask about this dashboard, or tell me what to change.`}
      {...props}
    />
  );
}
