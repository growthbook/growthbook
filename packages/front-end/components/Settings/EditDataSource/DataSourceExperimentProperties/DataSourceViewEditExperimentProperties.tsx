import React, { FC, useCallback, useState } from "react";
import { PiPencilSimple } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import {
  DataSourceEvents,
  DataSourceInterfaceWithParams,
} from "shared/types/datasource";
import cloneDeep from "lodash/cloneDeep";
import { DataSourceQueryEditingModalBaseProps } from "@/components/Settings/EditDataSource/types";
import { DataSourceEditExperimentEventPropertiesModal } from "@/components/Settings/EditDataSource/DataSourceExperimentProperties/DataSourceEditExperimentEventPropertiesModal";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Button from "@/ui/Button";
import Heading from "@/ui/Heading";
import Metadata from "@/ui/Metadata";
import { IdentifierCode } from "@/components/Experiment/AssignmentQueryFields";

type DataSourceViewEditExperimentPropertiesProps =
  DataSourceQueryEditingModalBaseProps;

export const DataSourceViewEditExperimentProperties: FC<
  DataSourceViewEditExperimentPropertiesProps
> = ({ onSave, onCancel, dataSource, canEdit = true }) => {
  const [uiMode, setUiMode] = useState<"view" | "edit">("view");

  const permissionsUtil = usePermissionsUtil();
  canEdit = canEdit && permissionsUtil.canUpdateDataSourceSettings(dataSource);

  const handleEdit = useCallback(() => {
    setUiMode("edit");
  }, []);

  const handleCancel = useCallback(() => {
    setUiMode("view");
    onCancel();
  }, [onCancel]);

  const handleSave = useCallback(
    async (eventProperties: DataSourceEvents) => {
      const copy = cloneDeep<DataSourceInterfaceWithParams>(dataSource);
      copy.settings.events = eventProperties;
      await onSave(copy);
    },
    [dataSource, onSave],
  );

  if (!dataSource) {
    console.error("ImplementationError: dataSource cannot be null");
    return null;
  }

  const events = dataSource.settings?.events;
  const value = (v?: string) =>
    v ? <IdentifierCode>{v}</IdentifierCode> : "–";

  return (
    <Box>
      <Flex align="start" justify="between" gap="3" mb="3">
        <Heading as="h3" size="md" mb="0">
          Query Settings
        </Heading>
        {canEdit && (
          <Box mt="-1">
            <Button
              variant="outline"
              icon={<PiPencilSimple />}
              onClick={handleEdit}
            >
              Edit
            </Button>
          </Box>
        )}
      </Flex>

      <Flex direction="column" gap="2">
        <Metadata
          label="Experiment event"
          value={value(events?.experimentEvent)}
        />
        <Metadata
          label="Experiment id property"
          value={value(events?.experimentIdProperty)}
        />
        <Metadata
          label="Variation id property"
          value={value(events?.variationIdProperty)}
        />
        <Metadata
          label="User id property"
          value={
            <>
              <IdentifierCode>distinct_id</IdentifierCode>
              {events?.extraUserIdProperty && (
                <>
                  {" + "}
                  <IdentifierCode>{events.extraUserIdProperty}</IdentifierCode>
                </>
              )}
            </>
          }
        />
      </Flex>

      {/* region Add/Edit modal */}

      {uiMode === "edit" ? (
        <DataSourceEditExperimentEventPropertiesModal
          dataSource={dataSource}
          onCancel={handleCancel}
          onSave={handleSave}
        />
      ) : null}

      {/* endregion Add/Edit modal */}
    </Box>
  );
};
