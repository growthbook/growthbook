import ConfirmDialog from "@/ui/ConfirmDialog";
import type { WorkItem } from "./types";

export default function DismissAllDialog({
  work,
  dismissAll,
  close,
}: {
  work: WorkItem[];
  dismissAll: () => Promise<void>;
  close: () => void;
}) {
  const forTeam = work.some((item) => item.recipient.type === "team");
  return (
    <ConfirmDialog
      title={`Dismiss ${work.length} to-dos?`}
      content={`Dismissed to-dos aren't deleted. They move to your history, under All on the Notifications page.${
        forTeam
          ? " Any sent to your team are dismissed for everyone on it."
          : ""
      }`}
      yesText="Dismiss all"
      onConfirm={async () => {
        await dismissAll();
        close();
      }}
      onCancel={close}
    />
  );
}
