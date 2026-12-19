import { Box, Flex } from "@radix-ui/themes";
import { useState } from "react";
import {
  PiMinusSquare,
  PiPencilSimpleLine,
  PiPlusSquare,
  PiSparkle,
} from "react-icons/pi";
import {
  DashboardInterface,
  DashboardContentChange,
  DashboardVersionInterface,
  diffDashboardContent,
} from "shared/enterprise";
import { useAuth } from "@/services/auth";
import { useAISettings } from "@/hooks/useOrgSettings";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import { TextField } from "@/ui/TextField";
import Text from "@/ui/Text";
import styles from "./DashboardBuilder.module.scss";

// What the first publish of a new dashboard holds, and a note for its history.
export function ChangeIcon({ type }: { type: DashboardContentChange["type"] }) {
  return type === "block-added" ? (
    <PiPlusSquare className={styles.added} />
  ) : type === "block-removed" ? (
    <PiMinusSquare className={styles.removed} />
  ) : (
    <PiPencilSimpleLine className={styles.edited} />
  );
}

export default function DashboardDraftChanges({
  dashboard,
  draft,
  note,
  setNote,
  onRevert,
}: {
  dashboard: DashboardInterface;
  draft: DashboardVersionInterface;
  note: string;
  setNote: (note: string) => void;
  // Puts one change back to what is published.
  onRevert?: (
    target: Pick<DashboardContentChange, "blockId" | "setting">,
  ) => Promise<void>;
}) {
  const { apiCall } = useAuth();
  const { aiEnabled } = useAISettings();
  const [drafting, setDrafting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changes = diffDashboardContent(dashboard, draft.content);

  const draftNote = async () => {
    setDrafting(true);
    setError(null);
    try {
      const res = await apiCall<{ summary: string }>(
        `/dashboards/${dashboard.id}/draft/summary`,
        { method: "POST" },
      );
      setNote(res.summary);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    setDrafting(false);
  };

  return (
    <Flex direction="column" gap="3">
      {error ? <Callout status="error">{error}</Callout> : null}
      <Box className={styles.card}>
        <Flex px="3" py="2">
          <Text size="sm" weight="medium" color="text-low">
            First version
          </Text>
        </Flex>
        {changes.map((change) => {
          return (
            <Flex
              key={`${change.type}:${change.blockId ?? change.setting}`}
              align="center"
              gap="3"
              px="3"
              py="2"
              className={styles.changeRow}
            >
              <ChangeIcon type={change.type} />
              <Flex flexGrow="1" minWidth="0">
                <Text size="sm">{change.summary}</Text>
              </Flex>
              {onRevert ? (
                <Button
                  variant="ghost"
                  color="gray"
                  size="sm"
                  aria-label={`Revert: ${change.summary}`}
                  setError={setError}
                  onClick={() =>
                    onRevert({
                      blockId: change.blockId,
                      setting: change.setting,
                    })
                  }
                >
                  Revert
                </Button>
              ) : null}
            </Flex>
          );
        })}
      </Box>
      <TextField
        id="dashboard-version-note"
        size="sm"
        label={
          <Flex align="end" justify="between" gap="3" mb="2">
            <Flex direction="column">
              <Text
                as="label"
                htmlFor="dashboard-version-note"
                size="sm"
                weight="medium"
              >
                Version note
              </Text>
              <Text size="sm" color="text-low">
                Optional. Shows in Version History.
              </Text>
            </Flex>
            {/* Only for an empty note, so a draft never replaces what was typed. */}
            {aiEnabled && changes.length > 0 && !note.trim() ? (
              <Button
                variant="ghost"
                size="sm"
                icon={<PiSparkle />}
                onClick={draftNote}
                loading={drafting}
              >
                Draft with AI
              </Button>
            ) : null}
          </Flex>
        }
        multiline
        // A reply that lands later would replace what was typed meanwhile.
        disabled={drafting}
        placeholder="e.g. Weekly signups and retention for the Q4 review"
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
    </Flex>
  );
}
