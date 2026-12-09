import { Box } from "@radix-ui/themes";
import { SavedGroupUploadDetails } from "shared/validators";
import Text from "@/ui/Text";
import { ProgressBar } from "@/ui/ProgressBar";

/** How often a modal checks whether a new version is ready yet. */
export const CHECK_INTERVAL_MS = 2000;

/** Where a new version is, from making its file to its check passing. */
export type UploadStage =
  | { type: "uploading"; progress: number }
  | { type: "queued" }
  | { type: "importing" }
  | { type: "saving" }
  | { type: "validating" }
  | { type: "valid"; version: number; idCount: number };

type ApiCall = <T>(url: string, options?: RequestInit) => Promise<T>;

/**
 * Waits for the background check of a new version. Null once `isClosed`
 * says the modal waiting for it has closed.
 */
export async function waitForUploadCheck(
  apiCall: ApiCall,
  savedGroupId: string,
  version: number,
  isClosed: () => boolean,
) {
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, CHECK_INTERVAL_MS));
    if (isClosed()) return null;
    const { upload } = await apiCall<SavedGroupUploadDetails>(
      `/saved-groups/${savedGroupId}/uploads/${version}`,
    );
    if (isClosed()) return null;
    if (upload.status.type !== "pending") return upload.status;
  }
}

/**
 * A new version's progress: making the file, then the check. It keeps the
 * same lines through every stage, so the modal doesn't change size as the
 * version moves along.
 */
export function UploadProgress({ stage }: { stage: UploadStage }) {
  // An import reports no progress, so its part fills when it finishes
  const percent =
    stage.type === "uploading"
      ? Math.round(stage.progress * 100)
      : stage.type === "queued" || stage.type === "importing"
        ? 0
        : 100;
  const label =
    stage.type === "uploading"
      ? "Uploading..."
      : stage.type === "queued"
        ? "Waiting to start..."
        : stage.type === "importing"
          ? "Importing from the warehouse..."
          : stage.type === "saving"
            ? "Saving the upload..."
            : stage.type === "validating"
              ? "Validating the file..."
              : `File version ${stage.version} is ready, with ${stage.idCount.toLocaleString()} IDs`;
  const color = stage.type === "valid" ? "green" : "violet";
  return (
    <Box mt="3">
      {/* Announces each stage; the percentage is visual only, so it isn't
          read on every tick */}
      <Box role="status">
        <Text as="p" color="text-mid">
          {label}
          {stage.type === "uploading" && (
            <span aria-hidden="true"> {percent}%</span>
          )}
        </Text>
      </Box>
      {/* The check's part stays unfilled until the file is valid */}
      <ProgressBar
        segments={[
          { id: "upload", weight: 80, completion: percent, color },
          {
            id: "check",
            weight: 20,
            completion: stage.type === "valid" ? 100 : 0,
            color,
          },
        ]}
      />
    </Box>
  );
}
