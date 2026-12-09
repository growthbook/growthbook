import { UserIdType } from "shared/types/datasource";
import React, { ReactElement, useState } from "react";
import { UseFormReturn } from "react-hook-form";
import { PiPlay } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import type { TestQueryRow } from "shared/types/integrations";
import type { TestQueryType } from "shared/types/query";
import { parseIntWithDefault } from "shared/util";
import CodeTextArea from "@/components/Forms/CodeTextArea";
import DisplayTestQueryResults from "@/components/Settings/DisplayTestQueryResults";
import Code from "@/components/SyntaxHighlighting/Code";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import { useAuth } from "@/services/auth";
import { validateSQL } from "@/services/datasources";
import { CursorData } from "./Segments/SegmentForm";

type TestQueryResults = {
  duration?: string;
  error?: string;
  results?: TestQueryRow[];
  sql?: string;
};

type Props = {
  userEnteredQuery: string;
  datasourceId: string;
  // eslint-disable-next-line
  form: UseFormReturn<any>;
  requiredColumns: Set<string>;
  showPreview?: boolean;
  placeholder?: string;
  helpText?: ReactElement;
  identityTypes?: UserIdType[];
  queryType:
    | "segment"
    | "dimension"
    | "metric"
    | "experiment-assignment"
    | "factTable";
  className?: string;
  setCursorData?: (data: CursorData) => void;
  showTestButton?: boolean;
  showHeadline?: boolean;
};

// Each editor's test runs get their own query type in the query log
const TEST_QUERY_TYPES: Record<Props["queryType"], TestQueryType> = {
  segment: "segmentTest",
  dimension: "dimensionTest",
  metric: "metricTest",
  "experiment-assignment": "exposureQueryTest",
  factTable: "factTableTest",
};

export default function SQLInputField({
  userEnteredQuery,
  datasourceId,
  form,
  requiredColumns,
  showPreview,
  placeholder = "",
  helpText,
  queryType,
  className,
  setCursorData,
  showTestButton = true,
  showHeadline = true,
}: Props) {
  const [testQueryResults, setTestQueryResults] =
    useState<TestQueryResults | null>(null);
  const { apiCall } = useAuth();

  const handleTestQuery = async () => {
    setTestQueryResults(null);
    try {
      validateSQL(userEnteredQuery, [...requiredColumns]);

      const res: TestQueryResults = await apiCall("/query/test", {
        method: "POST",
        body: JSON.stringify({
          query: userEnteredQuery,
          datasourceId: datasourceId,
          timestampColumn: requiredColumns.has("timestamp")
            ? "timestamp"
            : undefined,
          queryType: TEST_QUERY_TYPES[queryType],
        }),
      });

      setTestQueryResults(res);
    } catch (e) {
      setTestQueryResults({ error: e.message });
    }
  };

  return (
    <Box className={className}>
      {(showHeadline || showTestButton) && (
        <Flex align="center" justify="between" gap="3" mb="2">
          {showHeadline ? <Text weight="semibold">SQL query</Text> : <span />}
          {showTestButton && (
            <Button
              size="sm"
              variant="soft"
              icon={<PiPlay />}
              onClick={handleTestQuery}
            >
              Test query
            </Button>
          )}
        </Flex>
      )}
      {showPreview ? (
        <Code language="sql" code={userEnteredQuery} />
      ) : (
        <CodeTextArea
          required
          language="sql"
          value={userEnteredQuery}
          setValue={(sql) => form.setValue("sql", sql)}
          placeholder={placeholder}
          helpText={helpText}
          setCursorData={setCursorData}
        />
      )}
      {testQueryResults && (
        <DisplayTestQueryResults
          duration={parseIntWithDefault(testQueryResults.duration, 0)}
          results={testQueryResults.results || []}
          sql={testQueryResults.sql || ""}
          error={testQueryResults.error || ""}
          close={() => setTestQueryResults(null)}
        />
      )}
    </Box>
  );
}
