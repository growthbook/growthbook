import React, { FC, useMemo, useState } from "react";
import {
  DataSourceInterfaceWithParams,
  IdentityJoinQuery,
} from "shared/types/datasource";

import { useForm } from "react-hook-form";
import { Box, Flex, Grid } from "@radix-ui/themes";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import MultiSelectField from "@/ui/MultiSelectField";
import { validateSQL } from "@/services/datasources";
import EditSqlModal from "@/components/SchemaBrowser/EditSqlModal";
import Code from "@/components/SyntaxHighlighting/Code";
import EditSqlButton from "@/components/SchemaBrowser/EditSqlButton";
import { isDuplicateIdentityJoin } from "./utils";

type AddEditIdentityJoinModalProps = {
  identityJoin: IdentityJoinQuery | null;
  dataSource: DataSourceInterfaceWithParams;
  mode: "add" | "edit";
  onSave: (identityJoin: IdentityJoinQuery) => Promise<void>;
  onCancel: () => void;
};

export const AddEditIdentityJoinModal: FC<AddEditIdentityJoinModalProps> = ({
  identityJoin,
  mode,
  dataSource,
  onCancel,
  onSave,
}) => {
  const identityTypes = useMemo(
    () => dataSource.settings.userIdTypes || [],
    [dataSource.settings.userIdTypes],
  );
  const existingIdentityJoins = useMemo(
    () => dataSource.settings.queries?.identityJoins || [],
    [dataSource.settings.queries?.identityJoins],
  );

  const defaultQuery = useMemo(() => {
    return (
      "SELECT \n" +
      identityTypes
        .map(({ userIdType }) => `  ${userIdType} as ${userIdType}`)
        .join(", \n") +
      "\nFROM my_table"
    );
  }, [identityTypes]);

  const [sqlOpen, setSqlOpen] = useState(false);

  const form = useForm<IdentityJoinQuery>({
    defaultValues: {
      ids:
        mode === "add"
          ? identityTypes.map(({ userIdType }) => userIdType)
          : identityJoin?.ids || [],
      query: mode === "add" ? defaultQuery : identityJoin?.query || "",
    },
  });

  const handleSubmit = validatedSubmit(form, async (value) => {
    validateSQL(value.query, value.ids);

    await onSave(value);

    form.reset({
      ids: [],
      query: "",
    });
  });

  // region Validation

  const userEnteredIdentityJoinIds = form.watch("ids");
  const userEnteredQuery = form.watch("query");
  const userHasEnteredEnoughData =
    userEnteredQuery && userEnteredIdentityJoinIds.length >= 2;

  const isDuplicate = useMemo(() => {
    return (
      mode === "add" &&
      isDuplicateIdentityJoin(userEnteredIdentityJoinIds, existingIdentityJoins)
    );
  }, [existingIdentityJoins, mode, userEnteredIdentityJoinIds]);

  const saveEnabled = !isDuplicate && userHasEnteredEnoughData;

  // endregion Validation

  const modalTitle = useMemo(() => {
    if (mode === "add") {
      return "Add Identifier Join";
    }

    // @ts-expect-error TS(2531) If you come across this, please fix it!: Object is possibly 'null'.
    return `Edit Identifier Join: ${identityJoin.ids.join(" ↔ ")}`;
  }, [mode, identityJoin]);

  if (!identityJoin && mode === "edit") {
    console.error(
      "ImplementationError: identityJoin is required for Edit mode",
    );
    return null;
  }

  return (
    <>
      {sqlOpen && (
        <EditSqlModal
          close={() => setSqlOpen(false)}
          datasourceId={dataSource.id}
          requiredColumns={new Set(userEnteredIdentityJoinIds)}
          value={userEnteredQuery}
          save={async (sql) => form.setValue("query", sql)}
          sqlObjectInfo={{ objectType: "Identity Join" }}
        />
      )}
      <ModalStandard
        trackingEventModalType=""
        open={true}
        submit={handleSubmit}
        close={onCancel}
        size="lg"
        header={modalTitle}
        subheader="Queries that return a mapping between different identifier types"
        cta="Save"
        ctaEnabled={!!saveEnabled}
      >
        <Flex direction="column" gap="4">
          <Grid columns={{ initial: "1", sm: "2" }} gap="4">
            <Box>
              <MultiSelectField
                legacyHeight
                label="Identifier Types"
                value={userEnteredIdentityJoinIds}
                onChange={(value) => {
                  form.setValue("ids", value);
                }}
                options={identityTypes.map((idType) => ({
                  value: idType.userIdType,
                  label: idType.userIdType,
                }))}
              />
              {userEnteredIdentityJoinIds.length ? (
                <>
                  <strong>Required columns</strong>
                  <ul>
                    {userEnteredIdentityJoinIds.map((id) => (
                      <li key={id}>
                        <code>{id}</code>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </Box>
            <Flex direction="column" gap="3" align="start">
              <Box width="100%">
                <Code
                  language="sql"
                  code={userEnteredQuery}
                  expandable={true}
                />
              </Box>
              <EditSqlButton onClick={() => setSqlOpen(true)} />
            </Flex>
          </Grid>
        </Flex>
      </ModalStandard>
    </>
  );
};
