import React, { useState } from "react";
import { PresentationInterface } from "shared/types/presentation";
import { date } from "shared/dates";
import { Box, Flex } from "@radix-ui/themes";
import { PiPlayFill } from "react-icons/pi";
import ListPageTitle from "@/components/Layout/ListPageTitle";
import useApi from "@/hooks/useApi";
import LoadingOverlay from "@/components/LoadingOverlay";
import ShareModal from "@/components/Share/ShareModal";
import { useAuth } from "@/services/auth";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Text from "@/ui/Text";
import CopyToClipboard from "@/components/CopyToClipboard";
import Owner from "@/components/Avatar/Owner";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  RowMenuTrigger,
} from "@/ui/DropdownMenu";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import Button from "@/ui/Button";
import LinkButton from "@/ui/LinkButton";
import EmptyState from "@/components/EmptyState";
import Callout from "@/ui/Callout";

const PresentationPage = (): React.ReactElement => {
  const [openNewPresentationModal, setOpenNewPresentationModal] =
    useState(false);
  const [specificPresentation, setSpecificPresentation] =
    useState<PresentationInterface | null>(null);
  const [openEditPresentationModal, setOpenEditPresentationModal] =
    useState(false);
  const [sharableLink, setSharableLink] = useState("");
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const permissionsUtil = usePermissionsUtil();
  const { apiCall } = useAuth();

  const canCreatePresentation = permissionsUtil.canCreatePresentation();
  const canDeletePresentation = permissionsUtil.canDeletePresentation();
  const canEditPresentation = permissionsUtil.canUpdatePresentation();

  const {
    data: p,
    error: error,
    mutate,
  } = useApi<{
    presentations: PresentationInterface[];
    numExperiments: number;
  }>("/presentations");

  if (error) {
    return (
      <Callout status="error">
        An error occurred fetching the lists of shares.
      </Callout>
    );
  }
  if (!p) {
    return <LoadingOverlay />;
  }
  if (!p.presentations.length) {
    return (
      <>
        <EmptyState
          title="Present Experiment Results"
          description="Generate presentation to share with the team. Experiment review meetings are a great way to challenge assumptions and generate new ideas. Review meetings get everyone excited about experimentation."
          leftButton={
            <LinkButton
              href="https://docs.growthbook.io/using/programs#sharing"
              variant="outline"
              external
            >
              View docs
            </LinkButton>
          }
          rightButton={
            canCreatePresentation && (
              <Button onClick={() => setOpenNewPresentationModal(true)}>
                Create a presentation
              </Button>
            )
          }
        />
        <ShareModal
          title="New Presentation"
          modalState={openNewPresentationModal}
          setModalState={setOpenNewPresentationModal}
          refreshList={mutate}
        />
      </>
    );
  }

  return (
    <>
      <Box className="container-fluid pagecontents">
        <ListPageTitle
          size="lg"
          mt="3"
          mb="4"
          actions={
            canCreatePresentation && (
              <Button onClick={() => setOpenNewPresentationModal(true)}>
                New Presentation
              </Button>
            )
          }
        >
          Presentations
        </ListPageTitle>
        <Table
          variant="list"
          stickyHeader
          roundedCorners
          scrollX
          stickyLastColumn
          minTableWidth={720}
        >
          <TableHeader>
            <TableRow>
              <TableColumnHeader>Name</TableColumnHeader>
              <TableColumnHeader>Experiments</TableColumnHeader>
              <TableColumnHeader>Created by</TableColumnHeader>
              <TableColumnHeader>Created</TableColumnHeader>
              <TableColumnHeader />
            </TableRow>
          </TableHeader>
          <TableBody>
            {p.presentations.map((pres) => (
              <TableRow key={pres.id}>
                <TableCell>
                  <Text weight="medium">{pres.title}</Text>
                  {pres.description ? (
                    <Text as="p" size="sm" color="text-low">
                      {pres.description}
                    </Text>
                  ) : null}
                </TableCell>
                <TableCell>{pres.slides?.length ?? 0}</TableCell>
                <TableCell>
                  <Owner ownerId={pres.userId} gap="1" />
                </TableCell>
                <TableCell>{date(pres.dateCreated)}</TableCell>
                <TableCell justify="end">
                  <Flex align="center" justify="end" gap="3">
                    <LinkButton
                      href={`/present/${pres.id}`}
                      external
                      icon={<PiPlayFill />}
                      variant="soft"
                    >
                      Present
                    </LinkButton>
                    <DropdownMenu
                      trigger={
                        <RowMenuTrigger label={`Actions for ${pres.title}`} />
                      }
                      menuPlacement="end"
                      variant="soft"
                      open={openMenuId === pres.id}
                      onOpenChange={(o) => setOpenMenuId(o ? pres.id : null)}
                    >
                      {canEditPresentation && (
                        <DropdownMenuItem
                          onClick={() => {
                            setSpecificPresentation(pres);
                            setOpenEditPresentationModal(true);
                          }}
                        >
                          Edit
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        onClick={() => {
                          window.open(
                            `/present/${pres.id}?printMode=true`,
                            "_blank",
                          );
                        }}
                      >
                        Print view
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onClick={() => setSharableLink(`/present/${pres.id}`)}
                      >
                        Get link
                      </DropdownMenuItem>
                      {canDeletePresentation && (
                        <>
                          <DropdownMenuSeparator />
                          <DropdownMenuItem
                            color="red"
                            confirmation={{
                              confirmationTitle: `Delete presentation "${pres.title}"?`,
                              cta: "Delete",
                              submit: async () => {
                                await apiCall(`/presentation/${pres.id}`, {
                                  method: "DELETE",
                                  body: JSON.stringify({ id: pres.id }),
                                });
                                mutate();
                              },
                              closeDropdown: () => setOpenMenuId(null),
                            }}
                          >
                            Delete
                          </DropdownMenuItem>
                        </>
                      )}
                    </DropdownMenu>
                  </Flex>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Box>
      <ShareModal
        title="New Presentation"
        modalState={openNewPresentationModal}
        setModalState={setOpenNewPresentationModal}
        refreshList={mutate}
      />
      {specificPresentation ? (
        <ShareModal
          title="Edit Presentation"
          modalState={openEditPresentationModal}
          setModalState={setOpenEditPresentationModal}
          existing={specificPresentation}
          refreshList={mutate}
        />
      ) : null}
      {sharableLink && (
        <ModalStandard
          trackingEventModalType=""
          open={true}
          header="Shareable Link"
          close={() => setSharableLink("")}
          closeCta="Close"
          size="md"
        >
          <Flex direction="column" align="center" gap="3">
            <CopyToClipboard
              text={`${window.location.origin}${sharableLink}?printMode=true`}
              label="Print view"
              className="justify-content-center"
            />
            <CopyToClipboard
              text={`${window.location.origin}${sharableLink}`}
              label="Full presentation"
              className="justify-content-center"
            />
            <Text size="sm" color="text-low" align="center">
              (Users will need an account on your organization to view)
            </Text>
          </Flex>
        </ModalStandard>
      )}
    </>
  );
};
export default PresentationPage;
