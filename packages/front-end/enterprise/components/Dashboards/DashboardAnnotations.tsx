import { Box, Flex, IconButton } from "@radix-ui/themes";
import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PiFlag, PiFlagFill, PiPencilSimple, PiTrash } from "react-icons/pi";
import {
  DASHBOARD_ANNOTATION_TEXT_MAX,
  DashboardAnnotation,
  DashboardAnnotationInput,
} from "shared/enterprise";
import { date } from "shared/dates";
import { useUser } from "@/services/UserContext";
import { TextField } from "@/ui/TextField";
import Button from "@/ui/Button";
import Checkbox from "@/ui/Checkbox";
import { Popover } from "@/ui/Popover";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import type { ChartAnnotation } from "@/enterprise/components/ProductAnalytics/chartAnnotations";
import {
  BlockActionButton,
  DashboardAssistant,
  DashboardAssistantContext,
} from "./DashboardBlockAskAI";
import styles from "./DashboardBuilder.module.scss";

// Saves what `edit` makes of the draft's annotations.
export type SaveDashboardAnnotations = (
  edit: (annotations: DashboardAnnotation[]) => DashboardAnnotationInput[],
) => Promise<unknown>;

// The annotation open in a block's form, and what went wrong changing it from its chart.
type Editing = { id: string; blockId: string; error?: string };

interface DashboardAnnotations {
  annotations: DashboardAnnotation[];
  save?: SaveDashboardAnnotations;
  editing: Editing | null;
  setEditing: (editing: Editing | null) => void;
}
const DashboardAnnotationsContext = createContext<DashboardAnnotations | null>(
  null,
);

const NONE: DashboardAnnotation[] = [];

// What a block's header buttons work with: the dashboard's annotations and its assistant.
export function DashboardBlockActionsProvider({
  annotations = NONE,
  saveAnnotations: save,
  assistant = null,
  children,
}: {
  annotations?: DashboardAnnotation[];
  // Only for someone who can edit what is on screen.
  saveAnnotations?: SaveDashboardAnnotations;
  assistant?: DashboardAssistant | null;
  children: ReactNode;
}) {
  const [editing, setEditing] = useState<Editing | null>(null);
  return (
    <DashboardAssistantContext.Provider value={assistant}>
      <DashboardAnnotationsContext.Provider
        value={{ annotations, save, editing, setEditing }}
      >
        {children}
      </DashboardAnnotationsContext.Provider>
    </DashboardAssistantContext.Provider>
  );
}

const days = (a: { date: string; endDate?: string }) =>
  `${date(a.date, "UTC")}${a.endDate ? ` – ${date(a.endDate, "UTC")}` : ""}`;

// The annotations a block's chart draws: the dashboard's and its own. Empty outside a provider.
export function useBlockAnnotations(blockId?: string): ChartAnnotation[] {
  const context = useContext(DashboardAnnotationsContext);
  const { users } = useUser();
  // Read on click, so a new context does not redraw the chart.
  const latest = useRef(context);
  useEffect(() => {
    latest.current = context;
  });
  const annotations = context?.annotations;
  const canEdit = !!context?.save;
  return useMemo(
    () =>
      (annotations ?? []).flatMap((a) => {
        if (!blockId || (a.blockId && a.blockId !== blockId)) return [];
        const author = users.get(a.userId)?.name;
        return [
          {
            date: a.date,
            endDate: a.endDate,
            text: a.text,
            byline: author ? `Added by ${author}` : undefined,
            ...(canEdit
              ? {
                  onEdit: () =>
                    latest.current?.setEditing({ id: a.id, blockId }),
                  // A failed delete opens the form with its error, where it can be retried.
                  onDelete: () =>
                    latest.current
                      ?.save?.((list) => list.filter((n) => n.id !== a.id))
                      .catch((e) =>
                        latest.current?.setEditing({
                          id: a.id,
                          blockId,
                          error: e.message,
                        }),
                      ),
                }
              : {}),
          },
        ];
      }),
    [annotations, blockId, users, canEdit],
  );
}

type BlockProps = { blockId: string; blockTitle: string };

export function DashboardBlockAnnotations({ blockId, blockTitle }: BlockProps) {
  const context = useContext(DashboardAnnotationsContext);
  const [adding, setAdding] = useState(false);
  if (!context?.save) return null;
  const { editing, setEditing, save } = context;
  const annotations = context.annotations.filter(
    (a) => !a.blockId || a.blockId === blockId,
  );
  const edited =
    editing?.blockId === blockId
      ? (annotations.find((a) => a.id === editing.id) ?? null)
      : null;
  const close = () => {
    setAdding(false);
    if (edited) setEditing(null);
  };

  return (
    <Popover
      open={adding || !!edited}
      onOpenChange={(o) => (o ? setAdding(true) : close())}
      triggerAsChild
      side="bottom"
      align="end"
      trigger={
        <BlockActionButton
          tip="Annotate"
          color="gray"
          aria-label={`Annotate ${blockTitle}`}
        >
          <PiFlag />
        </BlockActionButton>
      }
      content={
        <AnnotationForm
          key={edited?.id ?? "new"}
          blockId={blockId}
          annotations={annotations}
          editing={edited}
          initialError={edited ? editing?.error : undefined}
          save={save}
          setEditing={(id) => setEditing(id ? { id, blockId } : null)}
          onClose={close}
        />
      }
    />
  );
}

// Keyed by the annotation being changed, so its fields start from it.
function AnnotationForm({
  blockId,
  annotations,
  editing,
  initialError,
  save,
  setEditing,
  onClose,
}: {
  blockId: string;
  annotations: DashboardAnnotation[];
  editing: DashboardAnnotation | null;
  initialError?: string;
  save: SaveDashboardAnnotations;
  setEditing: (id: string | null) => void;
  onClose: () => void;
}) {
  const [day, setDay] = useState(editing?.date ?? "");
  const [endDay, setEndDay] = useState(editing?.endDate ?? "");
  const [text, setText] = useState(editing?.text ?? "");
  const [allCharts, setAllCharts] = useState(!!editing && !editing.blockId);
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [saving, setSaving] = useState(false);
  return (
    <Flex asChild direction="column" gap="4" width="360px">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!day || !text.trim() || saving) return;
          setError(null);
          setSaving(true);
          const annotation = {
            date: day,
            // ISO days compare as text.
            ...(endDay > day ? { endDate: endDay } : {}),
            text: text.trim(),
            ...(allCharts ? {} : { blockId }),
          };
          save((list) =>
            editing
              ? list.map((a) =>
                  a.id === editing.id ? { ...annotation, id: a.id } : a,
                )
              : [...list, annotation],
          )
            .then(onClose)
            .catch((e) => {
              setError(e.message);
              setSaving(false);
            });
        }}
      >
        {annotations.length ? (
          <div className={styles.annotationList}>
            {annotations.map((a) => (
              <Flex
                key={a.id}
                align="center"
                gap="2"
                className={styles.annotationRow}
                data-editing={a.id === editing?.id}
              >
                <Flex direction="column" flexGrow="1" minWidth="0">
                  <Text size="sm" color="text-low">
                    {days(a)}
                    {a.blockId ? "" : " · All charts"}
                  </Text>
                  <Text weight="medium" truncate>
                    {a.text}
                  </Text>
                </Flex>
                <IconButton
                  type="button"
                  variant="ghost"
                  color="gray"
                  size="1"
                  aria-label={`Edit annotation on ${days(a)}`}
                  onClick={() => setEditing(a.id)}
                >
                  <PiPencilSimple />
                </IconButton>
                <IconButton
                  type="button"
                  variant="ghost"
                  color="gray"
                  size="1"
                  aria-label={`Delete annotation on ${days(a)}`}
                  onClick={() => {
                    setError(null);
                    save((list) => list.filter((n) => n.id !== a.id)).catch(
                      (e) => setError(e.message),
                    );
                  }}
                >
                  <PiTrash />
                </IconButton>
              </Flex>
            ))}
          </div>
        ) : null}
        <Flex align="center" gap="2">
          <span className={styles.annotationIcon}>
            <PiFlagFill />
          </span>
          <Heading as="h3" size="sm" mb="0">
            {editing ? "Edit Annotation" : "Add Annotation"}
          </Heading>
        </Flex>
        <Flex gap="3">
          <Box flexGrow="1" flexBasis="0" minWidth="0">
            <TextField
              label="Date"
              labelSize="sm"
              labelWeight="regular"
              type="date"
              max="9999-12-31"
              value={day}
              onChange={(e) => {
                setDay(e.target.value);
                if (endDay && endDay <= e.target.value) setEndDay("");
              }}
            />
          </Box>
          <Box flexGrow="1" flexBasis="0" minWidth="0">
            <TextField
              label="End (optional)"
              labelSize="sm"
              labelWeight="regular"
              type="date"
              min={day}
              max="9999-12-31"
              value={endDay}
              onChange={(e) => setEndDay(e.target.value)}
            />
          </Box>
        </Flex>
        <TextField
          label="Note"
          labelSize="sm"
          labelWeight="regular"
          placeholder="e.g. Pricing page deploy"
          maxLength={DASHBOARD_ANNOTATION_TEXT_MAX}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Checkbox
          label="Show on all charts"
          size="sm"
          value={allCharts}
          setValue={setAllCharts}
        />
        <HelperText status="info">
          Viewers see annotations once the draft is published.
        </HelperText>
        {error ? <HelperText status="error">{error}</HelperText> : null}
        <Flex justify="end" gap="2">
          <Button
            variant="ghost"
            color="gray"
            size="sm"
            onClick={() => (editing ? setEditing(null) : onClose())}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            type="submit"
            loading={saving}
            disabled={!day || !text.trim()}
          >
            {editing ? "Save" : "Add annotation"}
          </Button>
        </Flex>
      </form>
    </Flex>
  );
}
