import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import startCase from "lodash/startCase";
import { datetime } from "shared/dates";
import type { FeatureInterface } from "shared/types/feature";
import Metadata from "@/ui/Metadata";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import ValueDisplay from "@/components/Features/ValueDisplay";
import EditableValueFrame from "@/components/Features/EditableValueFrame";
import ForceSummary from "@/components/Features/ForceSummary";
import {
  EmptyValue,
  MarkdownValue,
  PersonValue,
} from "@/components/DetailsPanelFields";
import { ProjectName } from "@/components/AuditHistoryExplorer/DiffRenderUtils";
import { useHoldouts } from "@/hooks/useHoldouts";
import { useCustomFields } from "@/hooks/useCustomFields";
import { isBlank, isRecord } from "./fieldChanges";

const isPrimitive = (v: unknown) =>
  ["string", "number", "boolean"].includes(typeof v);

const isPrimitiveList = (v: unknown) =>
  Array.isArray(v) && v.every(isPrimitive);

// The page's value frame, with its copy and fullscreen buttons: for a value
// that is itself text or JSON.
export function ValueFrame({ value }: { value: unknown }) {
  return (
    <EditableValueFrame code framed={false} flush>
      {({ actionsOverlay, extraActions }) =>
        typeof value === "string" ? (
          <ValueDisplay
            value={value}
            type="string"
            multiline
            lineHeight={1.3}
            actionsOverlay={actionsOverlay}
            extraActions={extraActions}
          />
        ) : (
          <ValueDisplay
            value={JSON.stringify(value)}
            type="json"
            showFullscreenButton={!!value && typeof value === "object"}
            multiline
            lineHeight={1.3}
            actionsOverlay={actionsOverlay}
            extraActions={extraActions}
          />
        )
      }
    </EditableValueFrame>
  );
}

function Plain({ children }: { children: ReactNode }) {
  return (
    <Box style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
      <Text>{children}</Text>
    </Box>
  );
}

const PROJECT_FIELDS = new Set(["project", "projects", "targetingProjects"]);
const CUSTOM_FIELD_FIELDS = new Set(["allowedCustomFieldsInMetadata"]);

export function isReferenceField(field: string): boolean {
  return PROJECT_FIELDS.has(field) || CUSTOM_FIELD_FIELDS.has(field);
}

function CustomFieldName({ id }: { id: string }) {
  const name = useCustomFields().find((f) => f.id === id)?.name;
  return <>{name ?? id}</>;
}

// An id a field holds, as its name.
export function ReferenceName({ field, id }: { field: string; id: string }) {
  if (PROJECT_FIELDS.has(field)) return <ProjectName id={id} />;
  if (CUSTOM_FIELD_FIELDS.has(field)) return <CustomFieldName id={id} />;
  return <>{id}</>;
}

function ReferenceNames({ field, ids }: { field: string; ids: string[] }) {
  return (
    <>
      {ids.map((id, i) => (
        <span key={id}>
          {i > 0 ? ", " : ""}
          <ReferenceName field={field} id={id} />
        </span>
      ))}
    </>
  );
}

// A field's value as a reviewer reads it. Only a value that is itself JSON,
// below an object's first level, keeps the JSON frame.
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

export function ReadableValue({
  field,
  value,
}: {
  field: string;
  value: unknown;
}) {
  if (field === "archived") {
    return <Plain>{value ? "Archived" : "Active"}</Plain>;
  }
  if (isBlank(value)) return <EmptyValue />;
  if (typeof value === "string") {
    if (field === "owner") return <PersonValue id={value} />;
    if (field === "description") return <MarkdownValue markdown={value} />;
    if (isReferenceField(field)) {
      return (
        <Plain>
          <ReferenceName field={field} id={value} />
        </Plain>
      );
    }
    if (ISO_TIME.test(value)) return <Plain>{datetime(value)}</Plain>;
    return <Plain>{value}</Plain>;
  }
  if (typeof value === "boolean") return <Plain>{value ? "Yes" : "No"}</Plain>;
  if (typeof value === "number") {
    return <Plain>{value.toLocaleString()}</Plain>;
  }
  if (Array.isArray(value) && isPrimitiveList(value)) {
    return (
      <Plain>
        {isReferenceField(field) ? (
          <ReferenceNames field={field} ids={value.map(String)} />
        ) : (
          value.join(", ")
        )}
      </Plain>
    );
  }
  if (isRecord(value)) {
    return (
      <Flex direction="column" gap="3">
        {Object.entries(value).map(([k, v]) => (
          <Metadata
            key={k}
            size="sm"
            stacked
            label={startCase(k)}
            value={
              isPrimitive(v) || isBlank(v) || isPrimitiveList(v) ? (
                <ReadableValue field={k} value={v} />
              ) : (
                <ValueFrame value={v} />
              )
            }
          />
        ))}
      </Flex>
    );
  }
  return <ValueFrame value={value} />;
}

// The holdout a Feature Flag is in, and the value its holdout group gets.
export function HoldoutValue({
  value,
  feature,
}: {
  value: unknown;
  feature: FeatureInterface;
}) {
  const { holdoutsMap } = useHoldouts();
  if (!isRecord(value) || typeof value.id !== "string" || !value.id) {
    return <EmptyValue />;
  }
  return (
    <Flex direction="column" gap="2">
      <Text>
        <Link href={`/holdout/${value.id}`}>
          {holdoutsMap.get(value.id)?.name ?? value.id}
        </Link>
      </Text>
      {typeof value.value === "string" && (
        <ForceSummary label={null} value={value.value} feature={feature} />
      )}
    </Flex>
  );
}
