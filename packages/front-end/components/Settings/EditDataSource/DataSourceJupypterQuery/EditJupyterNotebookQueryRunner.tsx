import { FC } from "react";
import { useForm } from "react-hook-form";
import cloneDeep from "lodash/cloneDeep";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { Box, Flex, Grid } from "@radix-ui/themes";
import useMediaQuery from "@/hooks/useMediaQuery";
import CodeTextArea from "@/components/Forms/CodeTextArea";
import Code from "@/components/SyntaxHighlighting/Code";
import { IdentifierCode } from "@/components/Experiment/AssignmentQueryFields";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import { DataSourceQueryEditingModalBaseProps } from "@/components/Settings/EditDataSource/types";
import styles from "./EditJupyterNotebookQueryRunner.module.scss";

type EditJupyterNotebookQueryRunnerProps = DataSourceQueryEditingModalBaseProps;

export const EditJupyterNotebookQueryRunner: FC<
  EditJupyterNotebookQueryRunnerProps
> = ({ dataSource, onSave, onCancel }) => {
  if (!dataSource) {
    throw new Error("ImplementationError: dataSource cannot be null");
  }

  // Two columns from Radix's md breakpoint, where the editor fills the height.
  const wide = useMediaQuery("(min-width: 1024px)");
  const form = useForm({
    defaultValues: {
      query: dataSource.settings.notebookRunQuery || "",
    },
  });

  const handleSubmit = validatedSubmit(form, async (value) => {
    const copy = cloneDeep<DataSourceInterfaceWithParams>(dataSource);
    copy.settings.notebookRunQuery = value.query;
    await onSave(copy);
  });

  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      submit={handleSubmit}
      close={onCancel}
      size="max"
      fillOnPhone
      header="Edit Jupyter Notebook Query Runner"
      subheader="Used when exporting experiment results to a Jupyter notebook"
      cta="Save"
    >
      <Flex direction="column" gap="4">
        <Grid
          columns={{ initial: "1", md: "minmax(0, 3fr) minmax(0, 2fr)" }}
          gap="4"
        >
          <Box height={wide ? "calc(95vh - 232px)" : undefined}>
            <CodeTextArea
              label="Python runQuery definition"
              language="python"
              placeholder="def runQuery(sql):"
              value={form.watch("query")}
              setValue={(python) => form.setValue("query", python)}
              helpText={
                <>
                  Define <IdentifierCode>runQuery(sql)</IdentifierCode>, taking
                  a SQL string and returning a pandas data frame
                </>
              }
              minLines={20}
              fullHeight={wide}
              matchValueDisplay
              printMargin
            />
          </Box>
          <Flex direction="column" minWidth="0">
            <Box>
              <label>Example for Postgres or Redshift</label>
              <Code
                containerClassName={styles.flushTop}
                language="python"
                code={`import os
import psycopg2
import pandas as pd
from sqlalchemy import create_engine, text

# Use env variables or similar for passwords!
password = os.getenv('POSTGRES_PW')
connStr = f'postgresql+psycopg2://user:{password}@localhost'
dbConnection = create_engine(connStr).connect();

def runQuery(sql):
  return pd.read_sql(text(sql), dbConnection)`}
              />
            </Box>
          </Flex>
        </Grid>
      </Flex>
    </ModalStandard>
  );
};
