import { createPatch } from "diff";

export type DiffTextSection = { title: string; a: string; b: string };

// The unchanged lines the on-screen diffs keep around each change.
const CONTEXT_LINES = 3;
const DIFF_TIMEOUT_MS = 2000;

const endLine = (value: string) =>
  value === "" || value.endsWith("\n") ? value : `${value}\n`;

const prefixLines = (prefix: string, value: string) =>
  value
    ? value
        .split("\n")
        .map((line) => `${prefix}${line}\n`)
        .join("")
    : "";

function sectionPatch(
  { title, a, b }: DiffTextSection,
  sides: { before: string; after: string } | null,
): string {
  const named = (side: string | undefined) =>
    side ? `${title} (${side})` : title;
  const header = `--- ${named(sides?.before)}\n+++ ${named(sides?.after)}\n`;
  const patch = createPatch(title, endLine(a), endLine(b), "", "", {
    context: CONTEXT_LINES,
    timeout: DIFF_TIMEOUT_MS,
  });
  // Values too different to compare in time are copied whole.
  const body = patch
    ? patch.slice(patch.indexOf("@@"))
    : prefixLines("-", a) + prefixLines("+", b);
  return header + body.trimEnd();
}

// The sections of a JSON diff as one unified patch, titled as on screen.
export function diffText({
  entityName,
  entityNoun,
  diffs,
  sides = null,
}: {
  entityName: string;
  entityNoun: string;
  diffs: DiffTextSection[];
  sides?: { before: string; after: string } | null;
}): string {
  return [
    `Changes to ${entityNoun} "${entityName}"`,
    ...diffs.filter((d) => d.a !== d.b).map((d) => sectionPatch(d, sides)),
  ].join("\n\n");
}
