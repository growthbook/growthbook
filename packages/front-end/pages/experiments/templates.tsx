import React, { useState } from "react";
import { isEmpty } from "lodash";
import { ExperimentTemplateInterface } from "shared/types/experiment";
import { Box } from "@radix-ui/themes";
import ListPageTitle from "@/components/Layout/ListPageTitle";
import { TemplatesPage } from "@/components/Experiment/Templates/TemplatesPage";
import TemplateForm from "@/components/Experiment/Templates/TemplateForm";
import Button from "@/ui/Button";
import { useUser } from "@/services/UserContext";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useDefinitions } from "@/services/DefinitionsContext";

const ExperimentTemplatesPage: React.FC = () => {
  const { project, projects } = useDefinitions();
  const [openTemplateModal, setOpenTemplateModal] = useState<
    Partial<ExperimentTemplateInterface> | undefined
  >(undefined);
  const [openDuplicateTemplateModal, setOpenDuplicateTemplateModal] = useState<
    undefined | ExperimentTemplateInterface
  >(undefined);
  const { hasCommercialFeature } = useUser();
  const permissionsUtil = usePermissionsUtil();
  const hasTemplatesFeature = hasCommercialFeature("templates");
  const canAddTemplate = permissionsUtil.canViewExperimentTemplateModal(
    project,
    projects,
  );

  return (
    <>
      <Box className="contents experiments container-fluid pagecontents">
        <ListPageTitle
          mt="2"
          mb="5"
          actions={
            <Button
              onClick={() => setOpenTemplateModal({})}
              disabled={!hasTemplatesFeature || !canAddTemplate}
            >
              Add Template
            </Button>
          }
        >
          Experiment Templates
        </ListPageTitle>
        <TemplatesPage
          setOpenTemplateModal={setOpenTemplateModal}
          setOpenDuplicateTemplateModal={setOpenDuplicateTemplateModal}
        />
      </Box>
      {openTemplateModal && (
        <TemplateForm
          onClose={() => setOpenTemplateModal(undefined)}
          initialValue={openTemplateModal}
          source="templates-list"
          isNewTemplate={isEmpty(openTemplateModal)}
        />
      )}
      {openDuplicateTemplateModal && (
        <TemplateForm
          onClose={() => setOpenDuplicateTemplateModal(undefined)}
          initialValue={openDuplicateTemplateModal}
          source="templates-list"
          isNewTemplate={isEmpty(openTemplateModal)}
          duplicate
        />
      )}
    </>
  );
};

export default ExperimentTemplatesPage;
