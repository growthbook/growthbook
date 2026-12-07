import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import startCase from "lodash/startCase";
import type { FeatureInterface, FeatureValueType } from "shared/types/feature";
import { getValidation } from "shared/util";
import { datetime } from "shared/dates";
import Metadata from "@/ui/Metadata";
import Text from "@/ui/Text";
import Badge from "@/ui/Badge";
import Link from "@/ui/Link";
import ValueDisplay from "@/components/Features/ValueDisplay";
import EditableValueFrame from "@/components/Features/EditableValueFrame";
import ForceSummary from "@/components/Features/ForceSummary";
import FeatureValueTypeDisplay from "@/components/Features/FeatureValueTypeDisplay";
import JSONSchemaDescription from "@/components/Features/JSONSchemaDescription";
import {
  EmptyValue,
  MarkdownValue,
  OwnerField,
  PersonValue,
  ProjectField,
  TagsField,
} from "@/components/DetailsPanelFields";
import { ProjectName } from "@/components/AuditHistoryExplorer/DiffRenderUtils";
import { useHoldouts } from "@/hooks/useHoldouts";
import { useCustomFields } from "@/hooks/useCustomFields";
import { CUSTOM_FIELD_ROW, isBlank, isRecord } from "./fieldChanges";

const VALUE_TYPES: FeatureValueType[] = ["boolean", "string", "number", "json"];
const isValueType = (v: unknown): v is FeatureValueType =>
  VALUE_TYPES.some((t) => t === v);

const isPrimitive = (v: unknown) =>
  ["string", "number", "boolean"].includes(typeof v);

const isPrimitiveList = (v: unknown) =>
  Array.isArray(v) && v.every(isPrimitive);

function strings(v: unknown): string[] {
  return Array.isArray(v)
    ? v.filter((x): x is string => typeof x === "string")
    : [];
}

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

// As the Feature Flag page's Schema Validation section shows it, with the
// date it changed, so a schema saved again still reads as a change.
function SchemaValidation({ value }: { value: unknown }) {
  if (!isRecord(value)) return <EmptyValue />;
  // Read from the value itself: an empty schema fails to parse, and
  // getValidation then drops the date and the flag too.
  const enabled = value.enabled === true;
  const updated =
    typeof value.date === "string" || value.date instanceof Date
      ? value.date
      : null;
  const { jsonSchema } = getValidation({
    jsonSchema: value as FeatureInterface["jsonSchema"],
  });
  return (
    <Flex direction="column" align="start" gap="2">
      <Flex align="center" gap="2" wrap="wrap">
        <Badge
          label={enabled ? "Enabled" : "Not enabled"}
          color={enabled ? "green" : "gray"}
          variant="soft"
        />
        {updated ? (
          <Text size="sm" color="text-low">
            Updated {datetime(updated)}
          </Text>
        ) : null}
      </Flex>
      {enabled && jsonSchema ? (
        <JSONSchemaDescription jsonSchema={jsonSchema} />
      ) : null}
    </Flex>
  );
}

function CustomFieldRow({ id, value }: { id: string; value: unknown }) {
  const field = useCustomFields().find((f) => f.id === id);
  return (
    <Metadata
      size="sm"
      stacked
      label={field?.name ?? id}
      value={<ReadableValue field={id} value={value} />}
    />
  );
}

// One row of the Feature Flag panel's General section, for one side of a
// metadata change.
export function FeatureMetadataRow({
  row,
  metadata,
}: {
  row: string;
  metadata: unknown;
}) {
  const m = isRecord(metadata) ? metadata : {};
  const str = (k: string) => {
    const v = m[k];
    return typeof v === "string" ? v : "";
  };
  if (row.startsWith(CUSTOM_FIELD_ROW)) {
    const id = row.slice(CUSTOM_FIELD_ROW.length);
    const values = isRecord(m.customFields) ? m.customFields : {};
    return <CustomFieldRow id={id} value={values[id]} />;
  }
  switch (row) {
    case "description":
      return (
        <Metadata
          size="sm"
          stacked
          label="Description"
          value={<MarkdownValue markdown={str("description")} />}
        />
      );
    case "owner":
      return str("owner") ? (
        <OwnerField owner={str("owner")} />
      ) : (
        <Metadata size="sm" stacked label="Owner" value={<EmptyValue />} />
      );
    case "project":
      return str("project") ? (
        <ProjectField project={str("project")} />
      ) : (
        <Metadata size="sm" stacked label="Project" value={<EmptyValue />} />
      );
    case "targetingProjects": {
      const ids = strings(m.targetingProjects);
      return (
        <Metadata
          size="sm"
          stacked
          label="Targeting Projects"
          value={
            m.targetingAllProjects ? (
              <Text size="sm" color="text-mid">
                All Projects
              </Text>
            ) : ids.length ? (
              <Text size="sm" color="text-mid">
                <ReferenceNames field="targetingProjects" ids={ids} />
              </Text>
            ) : (
              <EmptyValue />
            )
          }
        />
      );
    }
    case "valueType": {
      const valueType = m.valueType;
      return (
        <Metadata
          size="sm"
          stacked
          label="Type"
          value={
            isValueType(valueType) ? (
              <Text size="sm" color="text-mid">
                <FeatureValueTypeDisplay
                  valueType={valueType}
                  baseConfig={str("baseConfig") || null}
                  maxWidth={200}
                />
              </Text>
            ) : (
              <EmptyValue />
            )
          }
        />
      );
    }
    case "tags":
      return <TagsField tags={strings(m.tags)} type="features" />;
    case "jsonSchema":
      return (
        <Metadata
          size="sm"
          stacked
          label="Schema Validation"
          value={<SchemaValidation value={m.jsonSchema} />}
        />
      );
    default:
      return (
        <Metadata
          size="sm"
          stacked
          label={startCase(row)}
          value={<ReadableValue field={row} value={m[row]} />}
        />
      );
  }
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
