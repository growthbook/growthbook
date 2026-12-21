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

// Checks are reads, so a few dropped requests in a row are retried rather
// than ending the wait.
const MAX_CHECK_ATTEMPTS = 5;

/**
 * Runs `check` every CHECK_INTERVAL_MS until it returns a result. Throws the
 * last error after MAX_CHECK_ATTEMPTS failed checks in a row. Null once
 * `isClosed` says the modal waiting for it has closed.
 */
export async function pollUntilDone<T>(
  check: () => Promise<T | null>,
  isClosed: () => boolean,
): Promise<T | null> {
  for (let failures = 0; ; ) {
    await new Promise((resolve) => setTimeout(resolve, CHECK_INTERVAL_MS));
    if (isClosed()) return null;
    let result: T | null;
    try {
      result = await check();
      failures = 0;
    } catch (e) {
      if (isClosed()) return null;
      if (++failures >= MAX_CHECK_ATTEMPTS) throw e;
      continue;
    }
    if (isClosed()) return null;
    if (result !== null) return result;
  }
}

/**
 * Waits for the background check of a new version. Null once `isClosed`
 * says the modal waiting for it has closed.
 */
export function waitForUploadCheck(
  apiCall: ApiCall,
  savedGroupId: string,
  version: number,
  isClosed: () => boolean,
) {
  return pollUntilDone(async () => {
    const { upload } = await apiCall<SavedGroupUploadDetails>(
      `/saved-groups/${savedGroupId}/uploads/${version}`,
    );
    return upload.status.type === "pending" ? null : upload.status;
  }, isClosed);
}

/** What the modal shows at a stage. */
export type StageDescription = {
  label: string;
  /** How full the bar's first part is, out of 100. */
  percent: number;
  /** "Cancel" while closing still stops the work, "Close" once it only stops watching. */
  closeLabel: "Cancel" | "Close";
  /** Why Close is held at this stage; null when it isn't. */
  closeDisabledReason: string | null;
};

/** Everything the modal shows for each stage, in one place. */
export function describeStage(stage: UploadStage): StageDescription {
  switch (stage.type) {
    case "uploading":
      return {
        label: "Uploading...",
        percent: Math.round(stage.progress * 100),
        closeLabel: "Cancel",
        closeDisabledReason: null,
      };
    case "saving":
      return {
        label: "Saving the upload...",
        percent: 100,
        closeLabel: "Cancel",
        // Brief, and closing now would still record the version
        closeDisabledReason: "Saving the upload. This takes a moment.",
      };
    // An import reports no progress, so its part fills when it finishes
    case "queued":
      return {
        label: "Waiting to start...",
        percent: 0,
        closeLabel: "Close",
        closeDisabledReason: null,
      };
    case "importing":
      return {
        label: "Importing from the warehouse...",
        percent: 0,
        closeLabel: "Close",
        closeDisabledReason: null,
      };
    case "validating":
      return {
        label: "Validating the file...",
        percent: 100,
        closeLabel: "Close",
        closeDisabledReason: null,
      };
    case "valid":
      return {
        label: `File version ${stage.version} is ready, with ${stage.idCount.toLocaleString()} IDs`,
        percent: 100,
        closeLabel: "Close",
        closeDisabledReason: null,
      };
  }
}

/**
 * A new version's progress: making the file, then the check. It keeps the
 * same lines through every stage, so the modal doesn't change size as the
 * version moves along.
 */
export function UploadProgress({ stage }: { stage: UploadStage }) {
  const { label, percent } = describeStage(stage);
  const color = stage.type === "valid" ? "green" : "violet";
  return (
    <Box>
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
