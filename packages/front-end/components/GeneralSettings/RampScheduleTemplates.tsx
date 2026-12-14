import { NO_ENVIRONMENT_BINDING } from "shared/permissions";
import React, { useEffect, useMemo, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { PiPlusBold, PiCaretDown, PiCaretUp } from "react-icons/pi";
import { RiDraggable } from "react-icons/ri";
import { HiBadgeCheck } from "react-icons/hi";
import {
  closestCenter,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { FeatureInterface } from "shared/types/feature";
import { RampScheduleTemplateInterface } from "shared/validators";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import { useEnvironments } from "@/services/features";
import { useUser } from "@/services/UserContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Button from "@/ui/Button";
import Checkbox from "@/ui/Checkbox";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Field from "@/components/Forms/Field";
import Table, {
  TableHeader,
  TableBody,
  TableRow,
  TableColumnHeader,
  TableCell,
} from "@/ui/Table";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import MonitoredIcon from "@/components/Features/RuleModal/MonitoredIcon";
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  ROW_MENU_COLUMN_WIDTH,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import RampScheduleSection, {
  defaultRampSectionState,
  buildTemplatePayload,
  templateToSectionState,
  formatRampStepSummary,
  isMonitoredTemplate,
  type RampSectionState,
} from "@/components/Features/RuleModal/RampScheduleSection";
import { SettingsGroup } from "./SettingsGroup";

// Minimal generic feature used when editing templates (no real feature context).
const GENERIC_FEATURE: Pick<FeatureInterface, "id" | "valueType" | "project"> =
  {
    id: "",
    valueType: "json",
    project: "",
  };

const DRAG_HANDLE_WIDTH = 40;
const MONITORED_WIDTH = 110;
const OFFICIAL_SLOT_WIDTH = 17;

interface EditModalProps {
  template?: RampScheduleTemplateInterface;
  onClose: () => void;
  onSave: () => void;
}

function EditModal({ template, onClose, onSave }: EditModalProps) {
  const { apiCall } = useAuth();
  const environments = useEnvironments();
  const [name, setName] = useState(template?.name ?? "");
  const [official, setOfficial] = useState(template?.official ?? false);
  const [rampState, setRampState] = useState<RampSectionState>(() => {
    if (template) {
      return templateToSectionState(template, "edit");
    }
    const s = defaultRampSectionState(undefined);
    return { ...s, mode: "create" };
  });

  return (
    <ModalStandard
      open
      trackingEventModalType="ramp-schedule-template-edit"
      close={onClose}
      header={template ? "Edit Template" : "New Template"}
      ctaEnabled={!!name.trim()}
      submit={async () => {
        const payload = {
          ...buildTemplatePayload({ ...rampState, name }),
          name: name.trim(),
          official,
        };
        if (template) {
          await apiCall(`/ramp-schedule-templates/${template.id}`, {
            method: "PUT",
            body: JSON.stringify(payload),
          });
        } else {
          await apiCall("/ramp-schedule-templates", {
            method: "POST",
            body: JSON.stringify(payload),
          });
        }
        onSave();
      }}
      cta="Save"
      size="lg"
    >
      <Flex direction="column" gap="6">
        <Flex direction="column" gap="4">
          <Field
            label="Template name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            markRequired
            containerStyle={{ marginBottom: 0 }}
          />
          <Checkbox
            label="Official template"
            value={official}
            setValue={setOfficial}
            description="Eligible to be used as the editor default for new ramps"
          />
        </Flex>
        <RampScheduleSection
          ruleRampSchedule={undefined}
          savedMonitoringConfig={template?.monitoringConfig}
          state={rampState}
          setState={setRampState}
          embedded
          hideNameField
          hideTemplateSave
          templateEditor
          feature={GENERIC_FEATURE as FeatureInterface}
          environments={environments.map((e) => e.id)}
        />
      </Flex>
    </ModalStandard>
  );
}

interface TemplateRowMenuProps {
  name: string;
  canEdit: boolean;
  canDelete: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onEdit: () => void;
  onDelete: () => Promise<void>;
  onMoveUp: () => void;
  onMoveDown: () => void;
}

function TemplateRowMenu({
  name,
  canEdit,
  canDelete,
  canMoveUp,
  canMoveDown,
  onEdit,
  onDelete,
  onMoveUp,
  onMoveDown,
}: TemplateRowMenuProps) {
  const [open, setOpen] = useState(false);

  return (
    <DropdownMenu
      trigger={<RowMenuTrigger label={`Actions for ${name}`} />}
      open={open}
      onOpenChange={setOpen}
      menuPlacement="end"
      variant="soft"
    >
      <DropdownMenuGroup>
        {canEdit && (
          <DropdownMenuItem
            onClick={() => {
              onEdit();
              setOpen(false);
            }}
          >
            Edit
          </DropdownMenuItem>
        )}
        {canDelete && (
          <DropdownMenuItem
            color="red"
            confirmation={{
              submit: onDelete,
              confirmationTitle: "Delete Template",
              cta: "Delete",
              getConfirmationContent: async () =>
                "Are you sure? This action cannot be undone.",
            }}
          >
            Delete
          </DropdownMenuItem>
        )}
        {(canMoveUp || canMoveDown) && <DropdownMenuSeparator />}
        {(canMoveUp || canMoveDown) && (
          <>
            <DropdownMenuItem
              disabled={!canMoveUp}
              onClick={() => {
                if (canMoveUp) {
                  onMoveUp();
                  setOpen(false);
                }
              }}
            >
              <PiCaretUp /> Move up
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!canMoveDown}
              onClick={() => {
                if (canMoveDown) {
                  onMoveDown();
                  setOpen(false);
                }
              }}
            >
              <PiCaretDown /> Move down
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuGroup>
    </DropdownMenu>
  );
}

function TemplateRowCells({
  template,
  showOfficial,
  canUpdate,
  onEdit,
}: {
  template: RampScheduleTemplateInterface;
  // Reserves the badge's slot on every row, so names line up.
  showOfficial: boolean;
  canUpdate: boolean;
  onEdit: () => void;
}) {
  return (
    <>
      <TableCell>
        <Flex direction="column" gap="1">
          <Flex align="center" gap="1" style={{ minWidth: 0 }}>
            {showOfficial && (
              <Flex
                align="center"
                flexShrink="0"
                style={{ width: OFFICIAL_SLOT_WIDTH }}
              >
                {template.official && (
                  <HiBadgeCheck
                    style={{
                      fontSize: "1.2em",
                      lineHeight: "1em",
                      marginTop: "-2px",
                      color: "var(--blue-11)",
                    }}
                  />
                )}
              </Flex>
            )}
            {canUpdate ? (
              <Link onClick={onEdit} weight="medium">
                {template.name}
              </Link>
            ) : (
              <Text weight="medium" size="md">
                {template.name}
              </Text>
            )}
          </Flex>
          <Text color="text-mid" size="sm">
            {showOfficial && (
              <Box
                as="span"
                display="inline-block"
                width={`${OFFICIAL_SLOT_WIDTH + 4}px`}
              />
            )}
            {formatRampStepSummary(template.steps)}
          </Text>
        </Flex>
      </TableCell>
      <TableCell style={{ width: MONITORED_WIDTH }}>
        {isMonitoredTemplate(template) && (
          <Flex justify="center" align="center" height="24px">
            <MonitoredIcon size={16} />
          </Flex>
        )}
      </TableCell>
    </>
  );
}

interface SortableTemplateRowProps {
  template: RampScheduleTemplateInterface;
  showOfficial: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onEdit: () => void;
  onDelete: () => Promise<void>;
  onMoveUp: () => void;
  onMoveDown: () => void;
}

function SortableTemplateRow({
  template,
  showOfficial,
  canUpdate,
  canDelete,
  canMoveUp,
  canMoveDown,
  onEdit,
  onDelete,
  onMoveUp,
  onMoveDown,
}: SortableTemplateRowProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: template.id });
  const style: React.CSSProperties = {
    transition,
    ...(isDragging
      ? { opacity: 0, pointerEvents: "none" as const }
      : { transform: CSS.Transform.toString(transform), opacity: 1 }),
  };

  return (
    <TableRow ref={setNodeRef} style={style} align="start">
      <TableCell style={{ width: DRAG_HANDLE_WIDTH }}>
        {canUpdate && (
          <Flex
            justify="center"
            align="center"
            height="24px"
            style={{
              color: "var(--slate-a8)",
              cursor: isDragging ? "grabbing" : "grab",
            }}
            {...attributes}
            {...listeners}
          >
            <RiDraggable size={16} />
          </Flex>
        )}
      </TableCell>
      <TemplateRowCells
        template={template}
        showOfficial={showOfficial}
        canUpdate={canUpdate}
        onEdit={onEdit}
      />
      <TableCell style={{ width: ROW_MENU_COLUMN_WIDTH }} justify="end">
        <TemplateRowMenu
          name={template.name}
          canEdit={canUpdate}
          canDelete={canDelete}
          canMoveUp={canUpdate && canMoveUp}
          canMoveDown={canUpdate && canMoveDown}
          onEdit={onEdit}
          onDelete={onDelete}
          onMoveUp={onMoveUp}
          onMoveDown={onMoveDown}
        />
      </TableCell>
    </TableRow>
  );
}

function StaticTemplateRow({
  template,
  showOfficial,
}: {
  template: RampScheduleTemplateInterface;
  showOfficial: boolean;
}) {
  return (
    <TableRow style={{ opacity: 0.85 }} align="start">
      <TableCell style={{ width: DRAG_HANDLE_WIDTH }}>
        <Flex
          justify="center"
          align="center"
          height="24px"
          style={{ color: "var(--slate-a8)" }}
        >
          <RiDraggable size={16} />
        </Flex>
      </TableCell>
      <TemplateRowCells
        template={template}
        showOfficial={showOfficial}
        canUpdate={false}
        onEdit={() => undefined}
      />
      <TableCell style={{ width: ROW_MENU_COLUMN_WIDTH }} />
    </TableRow>
  );
}

export default function RampScheduleTemplates() {
  const { data, mutate } = useApi<{
    rampScheduleTemplates: RampScheduleTemplateInterface[];
  }>("/ramp-schedule-templates");
  const { apiCall } = useAuth();
  const { hasCommercialFeature } = useUser();
  const permissionsUtil = usePermissionsUtil();

  const hasFeature = hasCommercialFeature("ramp-schedules");
  const canCreateOrUpdate =
    hasFeature && permissionsUtil.canEditFeatureDrafts({ project: undefined });
  const canDelete =
    hasFeature &&
    permissionsUtil.canDeleteFeature(
      { project: undefined },
      NO_ENVIRONMENT_BINDING,
    );

  const [editingTemplate, setEditingTemplate] = useState<
    RampScheduleTemplateInterface | null | false
  >(false);
  const [activeId, setActiveId] = useState<string | undefined>();
  // Local mirror of the server list so reorders feel instant before refetch.
  const [items, setItems] = useState<RampScheduleTemplateInterface[]>(
    data?.rampScheduleTemplates ?? [],
  );

  useEffect(() => {
    setItems(data?.rampScheduleTemplates ?? []);
  }, [data]);

  const sensors = useSensors(
    useSensor(MouseSensor, {}),
    useSensor(TouchSensor, {}),
    useSensor(KeyboardSensor, {}),
  );

  const showOfficial = items.some((t) => t.official);
  const activeTemplate = useMemo(
    () => items.find((t) => t.id === activeId) ?? null,
    [activeId, items],
  );

  // Move `oldId` into `newId`'s slot. Shared by drag-and-drop and the Move
  // up/down menu so both update the list immediately, then revert if the persist
  // fails — the table never shows an order the server didn't accept.
  const moveTemplate = async (oldId: string, newId: string) => {
    const oldIndex = items.findIndex((t) => t.id === oldId);
    const newIndex = items.findIndex((t) => t.id === newId);
    if (oldIndex < 0 || newIndex < 0) return;
    const previous = items;
    setItems(arrayMove(items, oldIndex, newIndex));
    try {
      await apiCall(`/ramp-schedule-templates/reorder`, {
        method: "POST",
        body: JSON.stringify({ oldId, newId }),
      });
      await mutate();
    } catch {
      setItems(previous);
    }
  };

  async function handleDragEnd(event: {
    active: { id: string };
    over: { id: string } | null;
  }) {
    const { active, over } = event;
    setActiveId(undefined);
    if (!over || active.id === over.id) return;
    await moveTemplate(String(active.id), String(over.id));
  }

  const deleteTemplate = async (template: RampScheduleTemplateInterface) => {
    await apiCall(`/ramp-schedule-templates/${template.id}`, {
      method: "DELETE",
    });
    await mutate();
  };

  return (
    <SettingsGroup
      id="ff-ramp"
      title={
        <PremiumTooltip commercialFeature="ramp-schedules">
          Ramp Schedule Templates
        </PremiumTooltip>
      }
      description="Reusable rollout schedules for flag rules."
      keywords="ramp schedule templates rollout gradual"
    >
      <Flex justify="end" align="center">
        <PremiumTooltip commercialFeature="ramp-schedules">
          <Button
            variant="outline"
            icon={<PiPlusBold />}
            onClick={() => canCreateOrUpdate && setEditingTemplate(null)}
            disabled={!canCreateOrUpdate}
          >
            New template
          </Button>
        </PremiumTooltip>
      </Flex>

      {items.length === 0 ? (
        <Text color="text-low" size="md">
          No templates yet.{" "}
          {hasFeature
            ? "Create one to quickly apply standard ramp schedules to Feature Flag rules."
            : "Upgrade to Pro to create and manage ramp schedule templates."}
        </Text>
      ) : (
        <DndContext
          sensors={sensors}
          onDragStart={(e) => setActiveId(String(e.active.id))}
          onDragEnd={handleDragEnd}
          onDragCancel={() => setActiveId(undefined)}
          collisionDetection={closestCenter}
        >
          <Table variant="list">
            <TableHeader>
              <TableRow>
                <TableColumnHeader style={{ width: DRAG_HANDLE_WIDTH }} />
                <TableColumnHeader>
                  <Flex gap="1">
                    {showOfficial && (
                      <Box flexShrink="0" width={`${OFFICIAL_SLOT_WIDTH}px`} />
                    )}
                    Name
                  </Flex>
                </TableColumnHeader>
                <TableColumnHeader
                  style={{ width: MONITORED_WIDTH, textAlign: "center" }}
                >
                  Monitored
                </TableColumnHeader>
                <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
              </TableRow>
            </TableHeader>
            <TableBody>
              <SortableContext
                items={items}
                strategy={verticalListSortingStrategy}
              >
                {items.map((tmpl, i) => (
                  <SortableTemplateRow
                    key={tmpl.id}
                    template={tmpl}
                    showOfficial={showOfficial}
                    canUpdate={canCreateOrUpdate}
                    canDelete={canDelete}
                    canMoveUp={i > 0}
                    canMoveDown={i < items.length - 1}
                    onEdit={() => setEditingTemplate(tmpl)}
                    onDelete={() => deleteTemplate(tmpl)}
                    onMoveUp={() => moveTemplate(tmpl.id, items[i - 1]!.id)}
                    onMoveDown={() => moveTemplate(tmpl.id, items[i + 1]!.id)}
                  />
                ))}
              </SortableContext>
            </TableBody>
          </Table>
          <DragOverlay>
            {activeId && activeTemplate ? (
              <Table variant="list">
                <TableBody>
                  <StaticTemplateRow
                    template={activeTemplate}
                    showOfficial={showOfficial}
                  />
                </TableBody>
              </Table>
            ) : null}
          </DragOverlay>
        </DndContext>
      )}

      {editingTemplate !== false && (
        <EditModal
          template={editingTemplate ?? undefined}
          onClose={() => setEditingTemplate(false)}
          onSave={async () => {
            await mutate();
            setEditingTemplate(false);
          }}
        />
      )}
    </SettingsGroup>
  );
}
