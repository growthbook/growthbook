import { useMemo } from "react";
import { SchemaField } from "shared/types/feature";
import useOrgSettings from "@/hooks/useOrgSettings";
import { LineMark } from "@/components/Forms/CodeTextArea";
import { getJsonPathLine } from "@/components/Features/jsonFieldLines";
import {
  describeFieldValueIssue,
  fieldValueIssues,
  fieldValueType,
  parseFieldValueInput,
} from "@/components/Configs/fieldSchema";

// A field's schema issues for its edited text, checked as it changes.
// `lineMarks` pins each to its line in a JSON editor. `blocking` is whether
// the org rejects a value with issues, or only warns.
export default function useFieldValueIssues(
  field: SchemaField | null,
  text: string,
  isNull = false,
): { issues: string[]; lineMarks: LineMark[]; blocking: boolean } {
  const blocking = useOrgSettings().blockPublishOnSchemaError !== false;
  return useMemo(() => {
    const parsed = parseFieldValueInput(text, field, isNull);
    if (isNull || parsed.kind === "error") {
      return { issues: [], lineMarks: [], blocking };
    }
    const isJson = fieldValueType(field) === "json";
    // Top to bottom, as the editor shows them.
    const found = fieldValueIssues(field, parsed.value)
      .map((issue) => ({
        text: describeFieldValueIssue(issue),
        line: isJson ? getJsonPathLine(text, issue.path) : null,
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
