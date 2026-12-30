import { Box, Flex, TextField } from "@radix-ui/themes";
import { useState } from "react";
import Modal, { Size } from "@/ui/Modal";
import ModalWarningBanner from "@/components/Modal/ModalWarningBanner";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "../Table";
import Button from "../Button";
import Link from "../Link";
import { Select, SelectItem } from "../Select";
import Text from "../Text";
import Checkbox from "../Checkbox";
import RadioGroup from "../RadioGroup";
import ModalForm, { useModalForm } from "./ModalForm";
import ModalStandard from "./Patterns/ModalStandard";
import ModalPaged from "./Patterns/ModalPaged";

function SubmitButton() {
  const { loading } = useModalForm();
  return (
    <Button type="submit" loading={loading}>
      Save
    </Button>
  );
}

// A table wider than the modal. It proves horizontal overflow is handled by the
// child itself and never spills into the modal body, which is vertical-scroll
// only. The design-system <Table> supplies the markup; the wrapping Box is the
// child-level horizontal scroll container.
function WideTable() {
  const columns = Array.from({ length: 12 }, (_, i) => `Metric ${i + 1}`);
  const rows = Array.from({ length: 4 }, (_, r) =>
    columns.map((_, c) => `R${r + 1}·C${c + 1}`),
  );
  return (
    <Box style={{ overflowX: "auto", maxWidth: "100%" }}>
      <Table variant="surface" style={{ minWidth: "1000px" }}>
        <TableHeader>
          <TableRow>
            {columns.map((column) => (
              <TableColumnHeader key={column}>{column}</TableColumnHeader>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((cells, r) => (
            <TableRow key={r}>
              {cells.map((cell, c) => (
                <TableCell key={c}>{cell}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Box>
  );
}

function ModalPagedStory({ close }: { close: () => void }) {
  const [kind, setKind] = useState("");
  const [name, setName] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  return (
    <ModalPaged
      open={true}
      close={close}
      header="Paged Modal"
      headerAction={<Link href="#">Read the docs</Link>}
      size="lg"
      trackingEventModalType=""
      cta="Publish"
      submit={async () => {}}
      pages={[
        {
          id: "kind",
          label: "Kind",
          blocked: !kind && "Pick a kind",
          // Picking a kind starts its own tracked flow, so Next counts as a submit.
          trackNext: true,
          content: (
            <RadioGroup
              value={kind}
              setValue={setKind}
              options={[
                { value: "quick", label: "Quick (skips the details page)" },
                { value: "full", label: "Full" },
              ]}
            />
          ),
        },
        {
          id: "details",
          label: "Details",
          hidden: kind === "quick",
          blocked: !name && "Enter a name",
          // Checked on Next; "taken" fails, as a server check would.
          onNext: async () => {
            await new Promise((resolve) => setTimeout(resolve, 500));
            if (name.trim() === "taken") {
              throw new Error("That name is taken");
            }
          },
          content: (
            <Flex direction="column" gap="1">
              <Text weight="semibold">Name (try &quot;taken&quot;)</Text>
              <TextField.Root
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Flex>
          ),
        },
        {
          id: "review",
          label: "Review",
          size: "md",
          blocked: !confirmed && 'Check "Confirm" to publish',
          content: <Text>Everything looks good.</Text>,
          aboveFooterContent: (
            <ModalWarningBanner
              controls={
                <Checkbox
                  label="Confirm"
                  value={confirmed}
                  setValue={setConfirmed}
                />
              }
            >
              Publishing applies immediately.
            </ModalWarningBanner>
          ),
        },
      ]}
    />
  );
}

function SinglePageStory({ close }: { close: () => void }) {
  return (
    <ModalPaged
      open={true}
      close={close}
      header="One page"
      trackingEventModalType=""
      submit={async () => {}}
      pages={[
        {
          id: "only",
          label: "Only",
          content: <Text>With one page it looks like ModalStandard.</Text>,
        },
      ]}
    />
  );
}

function SubmitDoneStory({ close }: { close: () => void }) {
  const [custom, setCustom] = useState(false);
  const [saved, setSaved] = useState("");
  return (
    <ModalPaged
      open={true}
      close={close}
      header="Save a view"
      trackingEventModalType=""
      cta="Save"
      onBack={custom ? () => setCustom(false) : undefined}
      submit={async () => setSaved(custom ? "Custom view" : "Default view")}
      done={{
        header: "View saved",
        content: <Text>{saved} is ready to use.</Text>,
        action: <Link href="#">Open it</Link>,
      }}
      pages={[
        {
          id: "view",
          label: "View",
          content: custom ? (
            <Text>Custom mode: Back returns to the default mode.</Text>
          ) : (
            <Flex direction="column" gap="2" align="start">
              <Text>Default mode.</Text>
              <Button variant="outline" onClick={() => setCustom(true)}>
                Switch to custom
              </Button>
            </Flex>
          ),
        },
      ]}
    />
  );
}

export default function ModalStories() {
  const [pattern, setPattern] = useState<
    | "standard-blocked"
    | "standard-takeover"
    | "standard-fill-on-phone"
    | "standard-center-on-phone"
    | "standard-fit-height"
    | "standard-stays-open"
    | "paged"
    | "paged-single"
    | "paged-done"
    | null
  >(null);
  const [size, setSize] = useState<Size | null>(null);
  const [scrolling, setScrolling] = useState(false);
  const [environment, setEnvironment] = useState("production");
  const [disableStickyBucketing, setDisableStickyBucketing] = useState(false);
  const openModal = (nextSize: Size, nextScrolling: boolean) => {
    setSize(nextSize);
    setScrolling(nextScrolling);
  };
  return (
    <>
      <Modal.Root
        open={!!size}
        onOpenChange={(open) => {
          if (!open) setSize(null);
        }}
        size={size ?? "md"}
        trackingEventModalType="test-modal"
      >
        <ModalForm
          onSubmit={() => {
            throw new Error("This is a test error");
          }}
        >
          <Modal.Header>
            <Modal.Title>GrowthBook Modal</Modal.Title>
            <Box width="140px">
              <Select value={environment} setValue={setEnvironment} size="sm">
                <SelectItem value="production">Production</SelectItem>
                <SelectItem value="staging">Staging</SelectItem>
                <SelectItem value="development">Development</SelectItem>
              </Select>
            </Box>
          </Modal.Header>
          <Modal.Description>
            {`This is a ${size === "md" ? "medium" : "large"} example modal`}
          </Modal.Description>
          <Modal.Body>
            <Flex direction="column" gap="5">
              <Flex direction="column" gap="1">
                <Text weight="semibold">Experiment name</Text>
                <TextField.Root placeholder="e.g. Homepage CTA test" />
              </Flex>
              <Flex direction="column" gap="1">
                <Text weight="semibold">Hypothesis</Text>
                <TextField.Root placeholder="If we change X, we expect Y because Z" />
              </Flex>
              <Checkbox
                label="Disable Sticky Bucketing"
                value={disableStickyBucketing}
                setValue={setDisableStickyBucketing}
              />
              {scrolling && (
                <>
                  {Array.from({ length: 10 }).map((_, i) => (
                    <Flex key={i} direction="column" gap="1">
                      <Text weight="semibold">{`Additional field ${i + 1}`}</Text>
                      <TextField.Root placeholder="Extra content to demonstrate the scrollbar" />
                    </Flex>
                  ))}
                  <Flex direction="column" gap="1">
                    <Text weight="semibold">
                      Wide table (scrolls horizontally on its own)
                    </Text>
                    <WideTable />
                  </Flex>
                </>
              )}
            </Flex>
          </Modal.Body>
          <Modal.Footer>
            <Modal.Close>
              <Button variant="ghost" onClick={() => setSize(null)}>
                Cancel
              </Button>
            </Modal.Close>
            <SubmitButton />
          </Modal.Footer>
        </ModalForm>
      </Modal.Root>

      {pattern === "standard-blocked" && (
        <ModalStandard
          open={true}
          close={() => setPattern(null)}
          header="Disabled with a reason"
          trackingEventModalType=""
          submit={async () => {}}
          ctaEnabled={false}
          ctaDisabledReason="Hover to see why the button is disabled"
        >
          <Text>The CTA explains itself in a tooltip.</Text>
        </ModalStandard>
      )}
      {pattern === "standard-takeover" && (
        <ModalStandard
          open={true}
          close={() => setPattern(null)}
          header="Full takeover"
          size="fill"
          trackingEventModalType=""
          closeCta={null}
          aboveBody={
            <Box px="5" py="2">
              <Text color="text-mid">
                Fixed above the body, e.g. a tab bar (aboveBody)
              </Text>
            </Box>
          }
          flushBody
        >
          <Flex height="100%">
            <Box
              p="4"
              width="240px"
              style={{ borderRight: "1px solid var(--gray-a5)" }}
            >
              <Text>Side pane</Text>
            </Box>
            <Box p="4" flexGrow="1">
              <Text>
                A flush body: edge to edge, its children lay out their own
                panes. No Close button (closeCta=null).
              </Text>
            </Box>
          </Flex>
        </ModalStandard>
      )}
      {pattern === "standard-fill-on-phone" && (
        <ModalStandard
          open={true}
          close={() => setPattern(null)}
          header="Workspace"
          size="max"
          fillOnPhone
          trackingEventModalType=""
          flushBody
        >
          <Flex height="100%" direction={{ initial: "column", sm: "row" }}>
            <Box
              p="4"
              width={{ sm: "240px" }}
              style={{ borderRight: "1px solid var(--gray-a5)" }}
            >
              <Text>Side pane</Text>
            </Box>
            <Box p="4" flexGrow="1">
              <Text>
                Floats at size=&quot;max&quot; on desktop. On a phone it is a
                sheet over the whole screen instead of a bottom sheet
                (fillOnPhone).
              </Text>
            </Box>
          </Flex>
        </ModalStandard>
      )}
      {pattern === "standard-center-on-phone" && (
        <ModalStandard
          open={true}
          close={() => setPattern(null)}
          header="Nothing behind it"
          fillOnPhone="center"
          closeCta={null}
          cta="Continue"
          submit={() => setPattern(null)}
          trackingEventModalType=""
        >
          <Text>
            A message with no page behind it. On a phone it sits in the middle
            of the whole screen (fillOnPhone=&quot;center&quot;).
          </Text>
        </ModalStandard>
      )}
      {pattern === "standard-fit-height" && (
        <ModalStandard
          open={true}
          close={() => setPattern(null)}
          header="Max width, content height"
          size="max"
          fitHeight
          trackingEventModalType=""
        >
          <Text>
            As wide as size=&quot;max&quot;, but only as tall as its content, up
            to 95vh (fitHeight).
          </Text>
        </ModalStandard>
      )}
      {pattern === "standard-stays-open" && (
        <ModalStandard
          open={true}
          close={() => setPattern(null)}
          header="Stays open after submit"
          trackingEventModalType=""
          submit={async () => {}}
          autoCloseOnSubmit={false}
        >
          <Text>
            Submitting succeeds and the modal stays open, e.g. while it hands
            off to another step (autoCloseOnSubmit=false).
          </Text>
        </ModalStandard>
      )}
      {pattern === "paged" && (
        <ModalPagedStory close={() => setPattern(null)} />
      )}
      {pattern === "paged-single" && (
        <SinglePageStory close={() => setPattern(null)} />
      )}
      {pattern === "paged-done" && (
        <SubmitDoneStory close={() => setPattern(null)} />
      )}

      <Flex direction="row" gap="3" wrap="wrap">
        <Button onClick={() => setPattern("standard-blocked")}>
          Standard, disabled with reason
        </Button>
        <Button onClick={() => setPattern("standard-takeover")}>
          Standard, full takeover
        </Button>
        <Button onClick={() => setPattern("standard-fill-on-phone")}>
          Standard, max that fills a phone
        </Button>
        <Button onClick={() => setPattern("standard-center-on-phone")}>
          Standard, centered on a phone
        </Button>
        <Button onClick={() => setPattern("standard-fit-height")}>
          Standard, max width with content height
        </Button>
        <Button onClick={() => setPattern("standard-stays-open")}>
          Standard, stays open after submit
        </Button>
        <Button onClick={() => setPattern("paged")}>Paged Modal</Button>
        <Button onClick={() => setPattern("paged-single")}>
          Paged Modal (one page)
        </Button>
        <Button onClick={() => setPattern("paged-done")}>
          Paged Modal (submit, then done)
        </Button>
        <Button onClick={() => openModal("md", false)}>Medium Modal</Button>
        <Button onClick={() => openModal("lg", false)}>Large Modal</Button>
        <Button onClick={() => openModal("md", true)}>
          Medium Modal (scrolling)
        </Button>
        <Button onClick={() => openModal("lg", true)}>
          Large Modal (scrolling)
        </Button>
      </Flex>
    </>
  );
}
