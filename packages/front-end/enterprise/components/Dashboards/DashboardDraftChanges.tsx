import { Box, Flex } from "@radix-ui/themes";
import { useState } from "react";
import {
  PiMinusSquare,
  PiPencilSimpleLine,
  PiPlusSquare,
  PiSparkle,
  PiUsers,
} from "react-icons/pi";
import {
  DashboardInterface,
  DashboardContentChange,
  DashboardVersionInterface,
  diffDashboardContent,
} from "shared/enterprise";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { useAISettings } from "@/hooks/useOrgSettings";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import { TextField } from "@/ui/TextField";
import Text from "@/ui/Text";
import TruncatedText from "@/ui/TruncatedText";
import ErrorDisplay from "@/ui/ErrorDisplay";
import Modal, { useModalContext } from "@/ui/Modal";
import ModalForm from "@/ui/Modal/ModalForm";
import { focusFirstField } from "@/ui/Modal/Patterns/ModalStandard";
import styles from "./DashboardBuilder.module.scss";

const AI_AUTHOR = "AI Assistant";

// What publishing the draft would change, who made each change, and a note for the history.
export function ChangeIcon({ type }: { type: DashboardContentChange["type"] }) {
  return type === "block-added" ? (
    <PiPlusSquare className={styles.added} />
  ) : type === "block-removed" ? (
    <PiMinusSquare className={styles.removed} />
  ) : (
    <PiPencilSimpleLine className={styles.edited} />
  );
}

export const changeCount = (count: number) =>
  count === 0 ? "no changes" : `${count} ${count === 1 ? "change" : "changes"}`;

export const changeSummary = (count: number, published: number) =>
  `${count === 0 ? "No changes" : changeCount(count)} since v${published}`;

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
  const { getUserDisplay } = useUser();
  const { aiEnabled } = useAISettings();
  const [drafting, setDrafting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // An AI edit names who asked for it; their prompts stay in their own chat.
  const who = (c: (typeof draft.changes)[number]) => ({
    ai: !!c.byAI,
    name: c.byAI
      ? `${AI_AUTHOR} for ${getUserDisplay(c.userId)}`
      : getUserDisplay(c.userId),
  });
  // Later changes win, so each block shows who touched it last.
  const authors = new Map(
    draft.changes.flatMap((c) => (c.blockId ? [[c.blockId, who(c)]] : [])),
  );
  // Setting changes are not recorded per setting, so name someone only when it is unambiguous.
  const settingAuthors = [
    ...new Map(
      draft.changes
        .filter((c) => c.type === "settings")
        .map((c) => [who(c).name, who(c)]),
    ).values(),
  ];
  const authorOf = (change: DashboardContentChange) =>
    change.blockId
      ? authors.get(change.blockId)
      : settingAuthors.length === 1
        ? settingAuthors[0]
        : undefined;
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

  const published = dashboard.publishedVersion;

  return (
    <Flex direction="column" gap="3">
      {error ? <Callout status="error">{error}</Callout> : null}
      <Box className={styles.card}>
        <Flex px="3" py="2" justify="between" gap="3">
          <Text size="sm" weight="medium" color="text-low">
            {!published
              ? "First version"
              : changeSummary(changes.length, published)}
          </Text>
          <Text size="sm" weight="medium" color="text-low">
            Changed by
          </Text>
        </Flex>
        {changes.map((change) => {
          const author = authorOf(change);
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
              <Flex align="center" gap="1" flexShrink="0">
                {author?.ai ? (
                  <PiSparkle className={styles.draftBarIcon} />
                ) : null}
                {author?.name ? (
                  <TruncatedText
                    text={author.name}
                    maxWidth={180}
                    size="sm"
                    color="text-low"
                  />
                ) : null}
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

function PublishDialogContent({
  close,
  ...props
}: React.ComponentProps<typeof DashboardDraftChanges> & {
  close: () => void;
}) {
  const { error, errorDetails, loading } = useModalContext();
  const version = `v${props.draft.version}`;
  return (
    <>
      <Flex direction="column" gap="3" minHeight="0">
        <Box>
          <Modal.Title>Publish {version}</Modal.Title>
          <Text size="sm" color="text-low">
            Review what changed. Revert anything you don’t want before it goes
            out.
          </Text>
        </Box>
        {error ? <ErrorDisplay error={error} details={errorDetails} /> : null}
        <Box minHeight="0" overflowY="auto">
          <DashboardDraftChanges {...props} />
        </Box>
      </Flex>
      <Modal.Footer justify="between" align="center">
        <Flex align="center" gap="1" minWidth="0">
          <PiUsers className={styles.mutedIcon} />
          {/* Wraps in the md dialog rather than running under the buttons. */}
          <Text size="sm" color="text-low">
            {props.dashboard.shareLevel === "private"
              ? "Only you and people with access"
              : "Everyone in your organization"}{" "}
            will see {version}
          </Text>
        </Flex>
        <Flex gap="3" align="center" flexShrink="0">
          <Button variant="ghost" onClick={close} disabled={loading}>
            Keep editing
          </Button>
          <Button type="submit" loading={loading}>
            Publish {version}
          </Button>
        </Flex>
      </Modal.Footer>
    </>
  );
}

// Composed from the Modal primitives: tighter padding and a little wider than the standard pattern.
export function DashboardPublishDialog({
  submit,
  ...props
}: React.ComponentProps<typeof PublishDialogContent> & {
  submit: () => Promise<unknown>;
}) {
  return (
    <Modal.Root
      open
      onOpenChange={(open) => {
        if (!open) props.close();
      }}
      padding="even"
      hasDescription={false}
      onOpenAutoFocus={focusFirstField}
      trackingEventModalType="publish-dashboard-draft"
    >
      <ModalForm
        onSubmit={async () => {
          await submit();
          props.close();
        }}
      >
        <PublishDialogContent {...props} />
      </ModalForm>
    </Modal.Root>
  );
}
