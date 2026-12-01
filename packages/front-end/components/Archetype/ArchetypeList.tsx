import React, { FC, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { ArchetypeInterface } from "shared/types/archetype";
import { Trans, useLingui } from "@lingui/react/macro";
import Link from "@/ui/Link";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useAuth } from "@/services/auth";
import Tooltip from "@/components/Tooltip/Tooltip";
import Code from "@/components/SyntaxHighlighting/Code";
import ArchetypeAttributesModal from "@/components/Archetype/ArchetypeAttributesModal";
import { useDefinitions } from "@/services/DefinitionsContext";
import Button from "@/ui/Button";
import { useUser } from "@/services/UserContext";
import PremiumEmptyState from "@/components/PremiumEmptyState";
import Badge from "@/ui/Badge";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import {
  ROW_MENU_COLUMN_WIDTH,
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";

export const ArchetypeList: FC<{
  archetypes: ArchetypeInterface[];
  archetypeErrors: Error | undefined;
  mutate: () => void;
}> = ({ archetypes, archetypeErrors, mutate }) => {
  const { t } = useLingui();
  const [editArchetype, setEditArchetype] =
    useState<Partial<ArchetypeInterface> | null>(null);
  const permissionsUtil = usePermissionsUtil();
  const { project, getProjectById } = useDefinitions();
  const { getOwnerDisplay, hasCommercialFeature } = useUser();

  const hasArchetypeFeature = hasCommercialFeature("archetypes");
  const canCreateGlobal = permissionsUtil.canCreateArchetype({
    projects: [project],
  });
  const { apiCall } = useAuth();

  if (archetypeErrors) {
    return (
      <Callout status="error">
        <Trans>An error occurred fetching the lists of archetypes.</Trans>
      </Callout>
    );
  }

  if (!hasArchetypeFeature) {
    return (
      <div className="mb-3">
        <PremiumEmptyState
          title={t`Create Reusable Archetypes`}
          description={t`Archetypes are named sets of attributes that help you test your features.`}
          commercialFeature="archetypes"
          learnMoreLink="https://docs.growthbook.io/features/rules#archetype"
        />
      </div>
    );
  }

  return (
    <>
      <div className="row mb-3">
        <div className="col">
          <h1>
            <Trans>Archetypes</Trans>
          </h1>
        </div>
        {canCreateGlobal && (
          <div className="col-auto">
            <Button
              onClick={() => {
                setEditArchetype({});
              }}
            >
              <Trans>Add Archetype</Trans>
            </Button>
          </div>
        )}
      </div>
      <p className="text-gray mb-3">
        <Trans>
          Archetypes are named sets of attributes that help you test your
          features.
        </Trans>
      </p>
      <div className="mb-3">
        <div className={`mb-3`}>
          <Table variant="list" stickyHeader={false} roundedCorners>
            <TableHeader>
              <TableRow>
                <TableColumnHeader>
                  <Trans>Archetype</Trans>
                </TableColumnHeader>
                <TableColumnHeader>
                  <Trans>Projects</Trans>
                </TableColumnHeader>
                <TableColumnHeader>
                  <Trans>Environments</Trans>
                </TableColumnHeader>
                <TableColumnHeader>
                  <Trans>Owner</Trans>
                </TableColumnHeader>
                <TableColumnHeader>
                  <Trans>Public</Trans>
                </TableColumnHeader>
                <TableColumnHeader style={{ width: ROW_MENU_COLUMN_WIDTH }} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {archetypes.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} justify="center">
                    <Trans>
                      No archetypes created. Click the &ldquo;Add
                      Archetype&rdquo; button to create one.
                    </Trans>
                    {!canCreateGlobal && (
                      <Text as="div" size="sm" color="text-mid">
                        <Trans>
                          (You do not have permissions to create archetypes)
                        </Trans>
                      </Text>
                    )}
                  </TableCell>
                </TableRow>
              )}
              {archetypes.map((archetype: ArchetypeInterface) => {
                const canEdit = permissionsUtil.canUpdateArchetype(
                  archetype,
                  {},
                );
                let parsedAttributes = {};
                try {
                  parsedAttributes = JSON.parse(archetype.attributes);
                } catch {
                  console.error(
                    "Failed to parse attributes. Invalid JSON string: " +
                      archetype.attributes,
                  );
                }
                const canDelete = permissionsUtil.canDeleteArchetype(archetype);
                return (
                  <TableRow key={archetype.id} align="start">
                    <TableCell>
                      <Tooltip
                        body={
                          <Code
                            code={JSON.stringify(parsedAttributes, null, 2)}
                            language="json"
                          />
                        }
                      >
                        {archetype.name}
                        {archetype.description && (
                          <Text as="div" size="sm" color="text-mid">
                            {archetype.description}
                          </Text>
                        )}
                      </Tooltip>
                    </TableCell>
                    <TableCell>
                      <Flex direction="column">
                        {(archetype.projects ?? []).map((id) => {
                          const pObj = getProjectById(id);
                          return pObj ? (
                            <Link key={pObj.id} href={`/project/${pObj.id}`}>
                              {pObj.name}
                            </Link>
                          ) : null;
                        })}
                      </Flex>
                    </TableCell>
                    <TableCell>
                      {archetype.environments &&
                      archetype.environments.length > 0 ? (
                        archetype.environments.map((env, i) => (
                          <Badge
                            key={env}
                            label={env}
                            color="gray"
                            ml={i === 0 ? "0" : "2"}
                          />
                        ))
                      ) : (
                        <Badge label={t`All environments`} color="gray" />
                      )}
                    </TableCell>
                    <TableCell>{getOwnerDisplay(archetype.owner)}</TableCell>
                    <TableCell>{archetype.isPublic ? t`Yes` : t`No`}</TableCell>
                    <TableCell justify="end">
                      {canEdit || canDelete ? (
                        <DropdownMenu
                          trigger={
                            <RowMenuTrigger
                              label={t`Actions for ${archetype.name}`}
                            />
                          }
                          menuPlacement="end"
                          variant="soft"
                        >
                          <DropdownMenuGroup>
                            {canEdit && (
                              <DropdownMenuItem
                                onClick={() => setEditArchetype(archetype)}
                              >
                                <Trans>Edit</Trans>
                              </DropdownMenuItem>
                            )}
                            {canDelete && (
                              <DropdownMenuItem
                                color="red"
                                confirmation={{
                                  submit: async () => {
                                    await apiCall(
                                      `/archetype/${archetype.id}`,
                                      { method: "DELETE" },
                                    );
                                    await mutate();
                                  },
                                  confirmationTitle: t`Delete Archetype`,
                                  cta: t`Delete`,
                                  getConfirmationContent: async () =>
                                    t`Are you sure? This action cannot be undone.`,
                                }}
                              >
                                <Trans>Delete</Trans>
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuGroup>
                        </DropdownMenu>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          {editArchetype && (
            <ArchetypeAttributesModal
              close={async () => {
                setEditArchetype(null);
                await mutate();
              }}
              initialValues={editArchetype}
              header={
                Object.keys(editArchetype).length === 0
                  ? t`Create Archetype`
                  : t`Edit Archetype`
              }
              source={"archetype-list"}
            />
          )}
        </div>
      </div>
    </>
  );
};
