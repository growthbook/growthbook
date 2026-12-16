import ConfirmDialog from "@/ui/ConfirmDialog";

export default function DismissAllDialog({
  count,
  dismissAll,
  close,
}: {
  count: number;
  dismissAll: () => Promise<void>;
  close: () => void;
}) {
  return (
    <ConfirmDialog
      title={`Dismiss ${count} review requests?`}
      content="Each one leaves your to-dos until someone asks you again"
      yesText="Dismiss all"
      onConfirm={async () => {
        await dismissAll();
        close();
      }}
      onCancel={close}
    />
  );
}
