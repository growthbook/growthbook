import React, { FC, useState } from "react";
import {
  DataSourceInterfaceWithParams,
  FeatureUsageQuery,
} from "shared/types/datasource";
import { useForm } from "react-hook-form";
import cloneDeep from "lodash/cloneDeep";
import uniqId from "uniqid";
import { Box, Flex } from "@radix-ui/themes";
import { TestQueryRow } from "shared/types/integrations";
import Code from "@/components/SyntaxHighlighting/Code";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import EditSqlModal from "@/components/SchemaBrowser/EditSqlModal";
import Callout from "@/ui/Callout";
import EditSqlButton from "@/components/SchemaBrowser/EditSqlButton";

type FeatureEvaluationQueryProps = {
  featureUsageQuery?: FeatureUsageQuery;
  dataSource: DataSourceInterfaceWithParams;
  mode: "add" | "edit";
  onSave: (featureUsageQuery: FeatureUsageQuery) => Promise<void>;
  onCancel: () => void;
};

export const FeatureEvaluationQueryModal: FC<FeatureEvaluationQueryProps> = ({
  featureUsageQuery,
  dataSource,
  mode,
  onSave,
  onCancel,
}) => {
  const [uiMode, setUiMode] = useState<"view" | "sql">("view");
  const modalTitle =
    mode === "add" ? "Add a Feature Usage query" : `Edit Feature Usage query`;

  const defaultQuery = `SELECT\n  timestamp as timestamp,\n  feature_key as feature_key,\n  value as value\nFROM my_table`;

  const form = useForm<FeatureUsageQuery>({
    defaultValues:
      mode === "edit" && featureUsageQuery
        ? cloneDeep<FeatureUsageQuery>(featureUsageQuery)
        : {
            id: uniqId("tbl_"),
            query: defaultQuery,
          },
  });

  const userEnteredQuery = form.watch("query");

  const handleSubmit = validatedSubmit(form, async (value) => {
    await onSave(value);

    form.reset({
      id: undefined,
      query: "",
    });
  });

  const requiredColumns = new Set(["timestamp", "feature_key"]);

  const saveEnabled = !!userEnteredQuery;

  if (!featureUsageQuery && mode === "edit") {
    console.error(
      "ImplementationError: featureUsageQuery is required for Edit mode",
    );
    return null;
  }

  const validateResponse = (result: TestQueryRow) => {
    if (!result) return;

    const requiredColumnsArray = Array.from(requiredColumns);
    const missingColumns = requiredColumnsArray.filter(
      (col) => !(col in result),
    );

    if (missingColumns.length > 0) {
      throw new Error(
        `You are missing the following columns: ${missingColumns.join(", ")}`,
      );
    }
  };

  return (
    <>
      {uiMode === "sql" && dataSource && (
        <EditSqlModal
          close={() => setUiMode("view")}
          datasourceId={dataSource.id || ""}
          requiredColumns={requiredColumns}
          value={userEnteredQuery}
          save={async (userEnteredQuery) => {
            form.setValue("query", userEnteredQuery);
          }}
          validateResponseOverride={validateResponse}
          sqlObjectInfo={{
            objectType: "Feature Usage Query",
          }}
        />
      )}

      <ModalStandard
        trackingEventModalType=""
        open={true}
        submit={handleSubmit}
        close={onCancel}
        size="lg"
        header={modalTitle}
        cta="Save"
        ctaEnabled={saveEnabled}
      >
        <Box>
          <Flex direction="column" gap="3">
            {userEnteredQuery === defaultQuery && (
              <Callout status="info">
                The prefilled query below may require editing to fit your data
                structure.
              </Callout>
            )}
            {userEnteredQuery && (
              <Code language="sql" code={userEnteredQuery} expandable={true} />
            )}
            <Box>
              <EditSqlButton onClick={() => setUiMode("sql")} />
            </Box>
          </Flex>
        </Box>
      </ModalStandard>
    </>
  );
};
