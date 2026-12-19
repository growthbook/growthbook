import { Box, Flex } from "@radix-ui/themes";
import clsx from "clsx";
import Text from "@/ui/Text";
import { HEADER_HEIGHT } from "@/components/Forms/CodeTextArea";
import MarkdownLinks from "@/components/Markdown/MarkdownLinks";
import InlineCode from "@/components/SyntaxHighlighting/InlineCode";
import {
  CODE_FONT_SIZE,
  CODE_LINE_HEIGHT,
} from "@/components/SyntaxHighlighting/codeTheme";
import ScrollArea from "@/ui/ScrollArea";
import styles from "./CustomHookModal.module.scss";

export type HookTestResult = {
  status: "" | "success" | "error";
  returnVal?: string;
  error?: string;
  warnings?: string[];
  log?: string;
  suppressed?: { error?: string; warnings?: string[] };
};

type Level = "success" | "error" | "warning" | "suppressed" | "output";

type Entry = {
  level: Level;
  tag: string;
  text?: string;
  format?: "links" | "code";
};

// The sandbox starts each logged call's line with its console method.
function logEntries(log: string): Entry[] {
  const entries: Entry[] = [];
  for (const line of log.split("\n")) {
    const [, method, text] = line.match(/^\[(log|error|debug)\] ?(.*)$/) ?? [];
    const last = entries[entries.length - 1];
    if (last && (!method || method === last.tag)) {
      last.text += `\n${method ? text : line}`;
    } else if (method || line.trim() !== "") {
      entries.push({
        level: method === "error" ? "error" : "output",
        tag: method ?? "log",
        text: method ? text : line,
        format: "code",
      });
    }
  }
  return entries;
}

function consoleEntries(result: HookTestResult): Entry[] {
  const suppressed = [
    ...(result.suppressed?.error ? [result.suppressed.error] : []),
    ...(result.suppressed?.warnings ?? []),
  ];
  return [
    result.status === "success"
      ? { level: "success", tag: "success" }
      : {
          level: "error",
          tag: "error",
          text: result.error || "The hook failed",
          format: "links",
        },
    ...(result.warnings ?? []).map(
      (text): Entry => ({
        level: "warning",
        tag: "warning",
        text,
        format: "links",
      }),
    ),
    ...suppressed.map(
      (text): Entry => ({
        level: "suppressed",
        tag: "suppressed",
        text,
        format: "links",
      }),
    ),
    ...(result.returnVal
      ? [
          {
            level: "output",
            tag: "return",
            text: result.returnVal,
            format: "code",
          } as Entry,
        ]
      : []),
    ...logEntries(result.log ?? ""),
  ];
}

function EntryText({ entry }: { entry: Entry }) {
  if (!entry.text) return null;
  if (entry.format === "code") {
    return (
      <InlineCode
        language="json"
        code={entry.text}
        fontSize={CODE_FONT_SIZE}
        lineHeight={CODE_LINE_HEIGHT}
      />
    );
  }
  return (
    <div>
      <MarkdownLinks text={entry.text} />
    </div>
  );
}

const FILL = { flex: 1, minHeight: 0 };

export default function HookTestConsole({
  result,
}: {
  result: HookTestResult;
}) {
  return (
    <Flex
      direction="column"
      flexGrow="1"
      minHeight="0"
      className={styles.console}
    >
      <div
        className={clsx(styles.referenceHeader, styles.consoleHeader)}
        style={{ height: HEADER_HEIGHT }}
      >
        <Text size="sm" weight="semibold" color="text-high" truncate>
          Test Results
        </Text>
      </div>
      <div
        className={styles.consoleBody}
        style={{ fontSize: CODE_FONT_SIZE, lineHeight: CODE_LINE_HEIGHT }}
      >
        <ScrollArea style={FILL}>
          <Box py="1" role="log" aria-label="Test output">
            {result.status === "" ? (
              <div className={styles.consoleIdle}>
                Run a test to see its output
              </div>
            ) : (
              consoleEntries(result).map((entry, i) => (
                <div
                  key={i}
                  className={styles.consoleEntry}
                  data-level={entry.level}
                >
                  <div className={styles.consoleTag}>{entry.tag}</div>
                  <EntryText entry={entry} />
                </div>
              ))
            )}
          </Box>
        </ScrollArea>
      </div>
    </Flex>
  );
}
