import ConfirmDialog from "@/ui/ConfirmDialog";

export default function DismissAllDialog({
  dismissAll,
  close,
}: {
  dismissAll: () => Promise<void>;
  close: () => void;
}) {
  return (
    <ConfirmDialog
      title="Remove these to-dos from your notification list?"
      content="They'll still be available in your notification history"
      yesText="Dismiss all"
      onConfirm={async () => {
        await dismissAll();
        close();
      }}
      onCancel={close}
    />
  );
}
