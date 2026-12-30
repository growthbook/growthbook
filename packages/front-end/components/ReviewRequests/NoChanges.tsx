import { PiGitDiff } from "react-icons/pi";
import type { ReviewRequestView } from "@/components/Notifications/types";
import EmptyStateMessage from "@/components/EmptyStateMessage";
import Frame from "@/ui/Frame";
import { isClosed } from "./utils";

function reason({ status, versions }: ReviewRequestView): string {
  if (!isClosed({ status })) return "Edits to this draft will show up here";
  return versions.base
    ? `It matches revision ${versions.base}`
    : "It’s the first revision, so there’s nothing to compare it with";
}

export default function NoChanges({ view }: { view: ReviewRequestView }) {
  return (
    <Frame mt="5" mb="0" py="6">
      <EmptyStateMessage
        icon={<PiGitDiff size={20} />}
        title={
          isClosed(view)
            ? "No changes in this revision"
            : "No changes in this draft"
        }
        description={reason(view)}
      />
    </Frame>
  );
}
