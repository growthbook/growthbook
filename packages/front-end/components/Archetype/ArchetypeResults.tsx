import React, { FC, Fragment, useState } from "react";
import { ArchetypeInterface } from "shared/types/archetype";
import { FeatureInterface, FeatureTestResult } from "shared/types/feature";
import { filterEnvironmentsByFeature } from "shared/util";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PiMagnifyingGlass } from "react-icons/pi";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import styles from "@/components/Archetype/ArchetypeResults.module.scss";
import { ArchetypeValueDisplay } from "@/components/Features/ValueDisplay";
import Code from "@/components/SyntaxHighlighting/Code";
import Tooltip from "@/ui/Tooltip";
import { Popover } from "@/ui/Popover";
import ScrollArea from "@/ui/ScrollArea";
import InlineCode from "@/components/SyntaxHighlighting/InlineCode";
import ArchetypeAttributesModal from "@/components/Archetype/ArchetypeAttributesModal";
import ArchetypeDetailsToggle from "@/components/Archetype/ArchetypeDetailsToggle";
import { useEnvironments } from "@/services/features";
import { parseFeatureResult } from "@/hooks/useArchetype";

const ArchetypeResults: FC<{
  feature: FeatureInterface;
  archetype: ArchetypeInterface[];
  featureResults: Record<string, FeatureTestResult[]>;
  onChange: () => void;
  // Only these environment columns; null for all of them.
  environmentIds?: string[] | null;
}> = ({
  feature,
  archetype,
  featureResults,
  onChange,
  environmentIds = null,
}) => {
  const enableAdvDebug = false;
  const [showExpandedResults, setShowExpandedResults] =
    useState<boolean>(false);
  const [showDetails, setShowDetails] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [showExpandedResultsId, setShowExpandedResultsId] = useState<
    string | null
  >(null);
  const [showExpandedResultsEnv, setShowExpandedResultsEnv] = useState<
    string | null
  >(null);
  const [editArchetype, setEditArchetype] =
    useState<Partial<ArchetypeInterface> | null>(null);

  const allEnvironments = useEnvironments();
  const environments = filterEnvironmentsByFeature(
    allEnvironments,
    feature,
  ).filter((e) => !environmentIds || environmentIds.includes(e.id));

  if (archetype.length === 0) {
    return null;
  }

  const detailsMap = new Map();
  Object.keys(featureResults).map((id) => {
    const res = featureResults[id];
    res.map((tr: FeatureTestResult) => {
      const { matchedRule, matchedRuleName, brief, debugLog } =
        parseFeatureResult(tr);
      detailsMap.set(id + tr.env, {
        matchedRuleName,
        matchedRule,
        brief,
        debugLog,
        results: tr,
        log: tr.log,
        archetype: archetype.find((u) => u.id === id),
      });
    });
  });

  const numEnvs = environments.length;

  const expandedResults = (details?: {
    matchedRuleName: string;
    matchedRule: object;
    brief: string;
    log: [string, never][];
    debugLog: string[];
    results: FeatureTestResult;
    archetype: ArchetypeInterface;
  }) => {
    if (!details) {
      return null;
    }
    return (
      <tr className={styles.expandedRow}>
        <td colSpan={numEnvs + 2}>
          <div className="row">
            <div className="col-12">
              <div className={styles.closeButton}>
                <button
                  className="btn btn-sm "
                  onClick={() => {
                    setShowExpandedResults(false);
                    setShowExpandedResultsId(null);
                    setShowExpandedResultsEnv(null);
                  }}
                >
                  <span aria-hidden="true" style={{ fontSize: "1.4rem" }}>
                    &times;
                  </span>
                </button>
              </div>
              <div className="text-center">
                <span className="uppercase-title text-muted">
                  Debug info for archetype{" "}
                  <strong>{details.archetype.name}</strong>{" "}
                  <strong>{details.results.env}</strong>
                </span>
              </div>
              {!details.results.enabled ? (
                <div className="text-center p-2 text-muted">
                  Feature disabled for this environment
                </div>
              ) : (
                <div className="">
                  <span className="text-muted">Matched rule:</span>{" "}
                  <strong>{details.matchedRuleName}</strong>
                </div>
              )}
            </div>
          </div>
          {details.results?.result && (
            <div className="row mt-3">
              {details.log?.length > 0 && (
                <div className="col">
                  <h5>Log</h5>
                  <div className="bg-white border border-light rounded">
                    {details.debugLog.map((log, i) => (
                      <div className="row mb-3" key={i}>
                        <div className="col-auto">
                          <div
                            key={i}
                            className={`text-light border rounded-circle ${"bg-purple"}`}
                            style={{
                              width: 28,
                              height: 28,
                              lineHeight: "26px",
                              textAlign: "center",
                              fontWeight: "bold",
                            }}
                          >
                            {i + 1}
                          </div>
                        </div>
                        <div className="col">{log}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              <div className="col">
                <h5>Attributes</h5>
                <Code
                  language="json"
                  code={JSON.stringify(
                    JSON.parse(details.archetype.attributes),
                    null,
                    2,
                  )}
                />
              </div>
              {details.results?.result?.experimentResult && (
                <div className="col">
                  <h5>Experiment result</h5>
                  <Code
                    language="json"
                    code={JSON.stringify(
                      details.results.result.experimentResult,
                      null,
                      2,
                    )}
                  />
                </div>
              )}
              {details.results?.result?.ruleId && (
                <div className="col">
                  <h5>Matched Rule</h5>
                  <Code
                    language="json"
                    code={JSON.stringify(details.matchedRule, null, 2)}
                  />
                </div>
              )}
              <div className="col">
                <h5>Feature value</h5>
                <Code
                  language="json"
                  code={JSON.stringify(
                    details.results?.featureDefinition,
                    null,
                    2,
                  )}
                />
              </div>
            </div>
          )}
        </td>
      </tr>
    );
  };

  return (
    <Box mt="6" mb="5">
      <Flex align="center" justify="between" gap="3" wrap="wrap">
        <CollapseTrigger
          caret="start"
          open={expanded}
          onOpenChange={setExpanded}
        >
          <Text size="lg" weight="semibold">
            Archetypes
          </Text>
        </CollapseTrigger>
        {expanded && (
          <Box ml="auto">
            <ArchetypeDetailsToggle
              showDetails={showDetails}
              setShowDetails={setShowDetails}
            />
          </Box>
        )}
      </Flex>
      <Collapse open={expanded}>
        <Box pt="3">
          <Table
            variant="list"
            roundedCorners
            scrollX
            stickyHeader={false}
            stickyFirstColumn
          >
            <TableHeader>
              <TableRow>
                <TableColumnHeader style={{ minWidth: 160 }}>
                  <Link href="/archetypes">Archetype</Link>
                </TableColumnHeader>
                {environments.map((env) => (
                  <TableColumnHeader key={env.id} style={{ minWidth: 130 }}>
                    {env.id}
                  </TableColumnHeader>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {archetype.map((archetype: ArchetypeInterface) => {
                if (!archetype.attributes) {
                  archetype.attributes = "{}";
                }
                let attrDisplay = "";
                try {
                  const attrsObj = JSON.parse(archetype.attributes);
                  attrDisplay = JSON.stringify(attrsObj, null, 2);
                } catch (e) {
                  console.error("Error parsing archetype attributes", e);
                }
                return (
                  <Fragment key={archetype.id}>
                    <TableRow
                      key={archetype.id}
                      className={`${
                        showExpandedResultsId === archetype.id
                          ? styles.rowExpanded
                          : ""
                      }`}
                    >
                      <TableCell>
                        <Flex align="start" gap="2">
                          <Box minWidth="0">
                            {archetype.name}
                            {archetype.description && (
                              <Text as="div" size="sm" color="text-mid">
                                {archetype.description}
                              </Text>
                            )}
                          </Box>
                          {attrDisplay && (
                            <AttributesPopover
                              attributes={attrDisplay}
                              name={archetype.name}
                            />
                          )}
                        </Flex>
                      </TableCell>
                      {environments.map((env) => {
                        const result = featureResults[archetype.id]?.find(
                          (r) => r.env === env.id,
                        );
                        if (!result) {
                          return (
                            <TableCell
                              key={env.id}
                              className={styles.valueCell}
                            >
                              <Text color="text-low">—</Text>
                            </TableCell>
                          );
                        }
                        return (
                          <TableCell
                            key={result.env}
                            className={`${styles.valueCell} cursor-pointer ${
                              showExpandedResultsId === archetype.id &&
                              showExpandedResultsEnv === result.env
                                ? styles.cellExpanded
                                : ""
                            }`}
                            onClick={() => {
                              if (enableAdvDebug) {
                                if (
                                  showExpandedResults &&
                                  showExpandedResultsId === archetype.id &&
                                  showExpandedResultsEnv === result.env
                                ) {
                                  setShowExpandedResults(false);
                                  setShowExpandedResultsId(null);
                                  setShowExpandedResultsEnv(null);
                                } else {
                                  setShowExpandedResults(true);
                                  setShowExpandedResultsId(archetype.id);
                                  setShowExpandedResultsEnv(result.env);
                                }
                              }
                            }}
                          >
                            {result.enabled ? (
                              <>
                                {ArchetypeValueDisplay({
                                  result,
                                  feature,
                                  showDetails,
                                })}
                              </>
                            ) : (
                              <Text color="text-low">disabled</Text>
                            )}
                          </TableCell>
                        );
                      })}
                    </TableRow>
                    {showExpandedResults &&
                      showExpandedResultsId === archetype.id && (
                        <>
                          {expandedResults(
                            detailsMap.get(
                              showExpandedResultsId + showExpandedResultsEnv,
                            ),
                          )}
                        </>
                      )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        </Box>
      </Collapse>
      {editArchetype && (
        <ArchetypeAttributesModal
          close={() => {
            setEditArchetype(null);
            onChange();
          }}
          initialValues={editArchetype}
          header={
            Object.keys(editArchetype).length === 0
              ? "Create Archetype"
              : "Edit Archetype"
          }
        />
      )}
    </Box>
  );
};

export default ArchetypeResults;

function AttributesPopover({
  attributes,
  name,
}: {
  attributes: string;
  name: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    // Off while the popover is open, so it can't show on top of it.
    <Tooltip content="View attributes" enabled={!open}>
      <span
        className={styles.revealOnHover}
        data-open={open || undefined}
        style={{ display: "inline-flex", flexShrink: 0 }}
      >
        <Popover
          open={open}
          onOpenChange={setOpen}
          side="right"
          align="start"
          showCloseButton
          triggerAsChild
          trigger={
            <IconButton
              type="button"
              variant="ghost"
              color="gray"
              size="1"
              radius="full"
              highContrast
              aria-label={`View attributes of ${name}`}
              // Centered on the name's first line rather than lifted by
              // ghost's negative margin.
              style={{ marginBlock: -1 }}
            >
              <PiMagnifyingGlass />
            </IconButton>
          }
          content={
            <Box style={{ maxWidth: "min(92vw, 440px)" }}>
              <Box mb="2">
                <Text size="sm" weight="medium" color="text-mid">
                  Attributes
                </Text>
              </Box>
              <ScrollArea
                direction="both"
                edgeCue="fade"
                style={{
                  maxHeight: 360,
                  background: "var(--slate-a2)",
                  borderRadius: 6,
                }}
              >
                <Box style={{ padding: "8px 10px" }}>
                  <InlineCode
                    language="json"
                    code={attributes}
                    fontSize="12px"
                  />
                </Box>
              </ScrollArea>
            </Box>
          }
        />
      </span>
    </Tooltip>
  );
}
