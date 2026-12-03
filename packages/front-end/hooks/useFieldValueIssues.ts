import { useMemo } from "react";
import { SchemaField } from "shared/types/feature";
import useOrgSettings from "@/hooks/useOrgSettings";
import { LineMark } from "@/components/Forms/CodeTextArea";
import { jsonPathLineFinder } from "@/components/Features/jsonFieldLines";
import {
  describeFieldValueIssue,
  fieldValueIssues,
  fieldValueType,
  parseFieldValueInput,
} from "@/components/Configs/fieldSchema";

export default function useFieldValueIssues(
  field: SchemaField | null,
  text: string,
  isNull = false,
  // A draft not armed to publish may hold a value with issues: publishing is
  // where they're rejected.
  draft = false,
): { issues: string[]; lineMarks: LineMark[]; blocking: boolean } {
  // Whether the org rejects a value with issues, or only warns.
  const blocksIssues = useOrgSettings().blockPublishOnSchemaError !== false;
  const blocking = blocksIssues && !draft;
  return useMemo(() => {
    if (!field || isNull) return { issues: [], lineMarks: [], blocking };
    const parsed = parseFieldValueInput(text, field, isNull);
    if (parsed.kind === "error") {
      return { issues: [], lineMarks: [], blocking };
    }
    const lineOf =
      fieldValueType(field) === "json" ? jsonPathLineFinder(text) : null;
    // Top to bottom, as the editor shows them.
    const found = fieldValueIssues(field, parsed.value)
      .map((issue) => ({
        text: describeFieldValueIssue(issue),
        line: lineOf?.(issue.path) ?? null,
      }))
      .sort((a, b) => (a.line ?? 0) - (b.line ?? 0));
    return {
      issues: found.map((issue) => issue.text),
      lineMarks: found.flatMap(({ text, line }) =>
        line === null
          ? []
          : [{ line, text, type: blocking ? "error" : "warning" } as const],
      ),
      blocking,
    };
  }, [text, field, isNull, blocking]);
}
