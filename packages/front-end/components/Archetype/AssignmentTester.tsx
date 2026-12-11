import React, { useEffect, useMemo, useState } from "react";
import { FeatureInterface, FeatureTestResult } from "shared/types/feature";
import { filterEnvironmentsByFeature, stemRuleId } from "shared/util";
import { ArchetypeInterface } from "shared/types/archetype";
import { FiAlertTriangle } from "react-icons/fi";
import { Box, Flex } from "@radix-ui/themes";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import { useAuth } from "@/services/auth";
import { useEnvironments } from "@/services/features";
import MultiSelectField from "@/ui/MultiSelectField";
import { ArchetypeValueDisplay } from "@/components/Features/ValueDisplay";
import Code from "@/components/SyntaxHighlighting/Code";
import Tooltip from "@/components/Tooltip/Tooltip";
import ArchetypeAttributesModal from "@/components/Archetype/ArchetypeAttributesModal";
import ArchetypeResults from "@/components/Archetype/ArchetypeResults";
import AttributeForm from "@/components/Archetype/AttributeForm";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { useUser } from "@/services/UserContext";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import { useArchetype } from "@/hooks/useArchetype";
import MinSDKVersionsList from "@/components/Features/MinSDKVersionsList";
import DatePicker from "@/components/DatePicker";
import Button from "@/ui/Button";
import Frame from "@/ui/Frame";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Collapse, { CollapseTrigger } from "@/ui/Collapse";
import Switch from "@/ui/Switch";
import { coveragePercentFormatter } from "@/services/utils";

export interface Props {
  feature: FeatureInterface;
  version: number;
  project?: string;
  startOpen?: boolean;
}

export default function AssignmentTester({
  feature,
  version,
  project,
  startOpen = true,
}: Props) {
  const [open, setOpen] = useState(startOpen);
  const [formValues, setFormValues] = useState({});
  const [results, setResults] = useState<null | FeatureTestResult[]>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [openArchetypeModal, setOpenArchetypeModal] =
    useState<null | Partial<ArchetypeInterface>>(null);
  const [skipRulesWithPrerequisites, setSkipRulesWithPrerequisites] =
    useState(false);
  const [evalDate, setEvalDate] = useState<Date | undefined>(new Date());
  const [selectedEnvs, setSelectedEnvs] = useState<string[]>([]);

  const allEnvironments = useEnvironments();
  const featureEnvironments = useMemo(
    () => filterEnvironmentsByFeature(allEnvironments, feature),
    [allEnvironments, feature],
  );

  const { data, mutate: mutateData } = useArchetype({
    feature,
    version,
    project,
    skipRulesWithPrerequisites,
  });

  const { apiCall } = useAuth();

  const hasPrerequisites = useMemo(() => {
    if (feature?.prerequisites?.length) return true;
    if ((feature?.rules ?? []).some((rule) => !!rule?.prerequisites?.length))
      return true;
    return false;
  }, [feature]);

  const hasScheduled = useMemo(() => {
    return (feature?.rules ?? []).some(
      (rule) => !!rule?.scheduleRules?.length || !!rule?.prerequisites?.length,
    );
  }, [feature]);
  const { hasCommercialFeature } = useUser();
  const hasArchetypeAccess = hasCommercialFeature("archetypes");

  useEffect(() => {
    apiCall<{
      results: FeatureTestResult[];
    }>(`/feature/${feature.id}/${version}/eval`, {
      method: "POST",
      body: JSON.stringify({
        attributes: formValues,
        skipRulesWithPrerequisites,
        evalDate: evalDate?.toISOString() ?? new Date().toISOString(),
      }),
    })
      .then((data) => {
        setResults(data.results);
      })
      .catch((e) => console.error(e));
  }, [
    formValues,
    apiCall,
    feature,
    version,
    skipRulesWithPrerequisites,
    evalDate,
  ]);

  const evalDateStr = evalDate?.toISOString().split("T")[0] ?? "";
  const isNow = evalDateStr === new Date().toISOString().split("T")[0];

  const showResults = () => {
    if (!results) {
      return <div>Add attributes to see results</div>;
    }

    const displayResults =
      selectedEnvs.length > 0
        ? results.filter((r) => selectedEnvs.includes(r.env))
        : results;

    if (displayResults.length === 0) {
      return (
        <div className="text-muted">
          No results for the selected environments.
        </div>
      );
    }

    const details = displayResults.map((tr) => {
      let matchedRule;
      const debugLog: string[] = [];
      if (tr?.result?.ruleId && tr?.featureDefinition?.rules) {
        // SDK payloads strip env suffixes from rule ids (`stem__env` → `stem`)
        // for telemetry continuity, but the UI's feature-definition mirror
        // can carry either form depending on payload stage. Match on stem
        // via the shared helper so we stay tolerant of both.
        const lookupStem = stemRuleId(tr.result.ruleId);
        matchedRule = tr.featureDefinition.rules.find(
          (r) =>
            r.id === tr.result?.ruleId || stemRuleId(r.id || "") === lookupStem,
        );
      }
      let matchedRuleName = "";
      if (tr?.result?.source === "experiment") {
        const expName =
          tr.result?.experimentResult?.name ||
          tr?.result?.experiment?.key ||
          null;
        matchedRuleName = "Experiment" + (expName ? " (" + expName + ")" : "");
      } else if (tr?.result?.source === "force") {
        matchedRuleName = "Forced";
        if (matchedRule && matchedRule?.coverage) {
          matchedRuleName =
            "Rollout (" +
            coveragePercentFormatter.format(matchedRule.coverage) +
            ")";
        }
      } else if (tr?.result?.source === "defaultValue") {
        matchedRuleName = "None - Returned Default Value";
      }
      if (tr?.log) {
        tr.log.forEach((log, n) => {
          const reason = log[0];
          if (reason === "Skip rule because of condition") {
            debugLog.push(
              `Rule ${
                n + 1
              }: Skipped because user did not match the rule conditions`,
            );
          } else if (reason === "In experiment") {
            debugLog.push(`Rule ${n + 1}: Included user in experiment rule`);
          } else if (reason === "Use default value") {
            debugLog.push(`No rules matched, using default value`);
          } else {
            debugLog.push(`Rule ${n + 1}: ${log[0]}`);
          }
        });
      }

      return { tr, matchedRule, matchedRuleName, debugLog };
    });

    return (
      <>
        <Table
          variant="list"
          roundedCorners
          scrollX
          stickyHeader={false}
          stickyFirstColumn
        >
          <TableHeader>
            <TableRow>
              <TableColumnHeader style={{ minWidth: 160 }} />
              {details.map(({ tr }) => (
                <TableColumnHeader key={tr.env} style={{ minWidth: 130 }}>
                  {tr.env}
                </TableColumnHeader>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            <TableRow>
              <TableCell>Ad hoc attributes</TableCell>
              {details.map(({ tr }) => (
                <TableCell key={tr.env}>
                  {tr.enabled ? (
                    ArchetypeValueDisplay({ result: tr, feature })
                  ) : (
                    <Text color="text-low">disabled</Text>
                  )}
                </TableCell>
              ))}
            </TableRow>
          </TableBody>
        </Table>
        <Box mt="3">
          <CollapseTrigger
            open={showDetails}
            onOpenChange={setShowDetails}
            caret="start"
          >
            <Text weight="medium">Evaluation details</Text>
          </CollapseTrigger>
          <Collapse open={showDetails}>
            <Flex direction="column" gap="5" pt="3">
              {details.map(({ tr, matchedRule, matchedRuleName, debugLog }) => (
                <Box key={tr.env}>
                  <Heading as="h5" size="sm" mb="2">
                    {tr.env}
                  </Heading>
                  {!tr.enabled ? (
                    <Text color="text-mid">Feature disabled</Text>
                  ) : (
                    <Flex direction="column" gap="3">
                      <Text>
                        <Text color="text-mid">Matched rule:</Text>{" "}
                        <Text weight="medium">{matchedRuleName || "None"}</Text>
                      </Text>
                      {debugLog.length > 0 && (
                        <Flex direction="column" gap="1">
                          {debugLog.map((log, n) => (
                            <Text key={n} size="sm">
                              {log}
                            </Text>
                          ))}
                        </Flex>
                      )}
                      {tr.result?.experimentResult && (
                        <Code
                          language="json"
                          filename="Experiment result"
                          code={JSON.stringify(
                            tr.result.experimentResult,
                            null,
                            2,
                          )}
                        />
                      )}
                      {tr.result?.ruleId && (
                        <Code
                          language="json"
                          filename="Matched rule"
                          code={JSON.stringify(matchedRule, null, 2)}
                        />
                      )}
                    </Flex>
                  )}
                </Box>
              ))}
            </Flex>
          </Collapse>
        </Box>
      </>
    );
  };

  return (
    <>
      <Box mb="4">
        <Heading mb="1" size="md" as="h3">
          Simulate Feature Rules
        </Heading>
        <Text as="p">
          Test how your rules will apply to users{" "}
          <Tooltip body="Enter attributes and see how Growthbook would evaluate this feature for the different environments. Will use draft rules."></Tooltip>
        </Text>
      </Box>
      {(hasPrerequisites || hasScheduled) && (
        <Flex align="start" gapX="7" gapY="4" wrap="wrap" mb="5">
          {hasScheduled && (
            <DatePicker
              id="evalDate"
              label="Evaluation date"
              helpText="Simulates the rules as scheduled on this date"
              date={evalDate}
              setDate={setEvalDate}
              precision="date"
              containerClassName="mb-0"
            />
          )}
          {hasPrerequisites && (
            <Box>
              <Box mb="2">
                <Text weight="medium">Prerequisites</Text>
              </Box>
              <Switch
                label="Skip rules with prerequisite targeting"
                id="skipRulesWithPrerequisites"
                value={skipRulesWithPrerequisites}
                onChange={(c) => setSkipRulesWithPrerequisites(c)}
              />
              <Box mt="2">
                <Text size="sm" color="text-mid">
                  Top-level:{" "}
                  <span style={{ color: "var(--green-11)" }}>pass</span> ·
                  Rules:{" "}
                  {skipRulesWithPrerequisites ? (
                    <span style={{ color: "var(--red-11)" }}>fail</span>
                  ) : (
                    <span style={{ color: "var(--green-11)" }}>pass</span>
                  )}
                </Text>
              </Box>
            </Box>
          )}
        </Flex>
      )}

      <div>
        {data && data?.archetype.length > 0 && (
          <ArchetypeResults
            feature={feature}
            archetype={data.archetype}
            featureResults={data.featureResults}
            onChange={() => mutateData()}
          />
        )}
      </div>

      <Frame>
        <CollapseTrigger open={open} onOpenChange={setOpen} caret="start">
          <Heading as="h4" size="sm" mb="0">
            Ad hoc attributes
          </Heading>
        </CollapseTrigger>
        <Collapse open={open}>
          <Box pt="3">
            <AttributeForm
              attributeValues={formValues}
              onChange={(attrs) => {
                setFormValues(attrs);
              }}
              hideTitle={true}
              headerContent={
                featureEnvironments.length > 1 ? (
                  <MultiSelectField
                    label="Environments"
                    placeholder="All environments"
                    value={selectedEnvs}
                    options={featureEnvironments.map((env) => ({
                      label: env.id,
                      value: env.id,
                    }))}
                    onChange={setSelectedEnvs}
                    helpText="Limit results and saved archetype to these environments. Leave empty for all."
                  />
                ) : null
              }
            />
            <Box mt="3">
              <PremiumTooltip commercialFeature="archetypes">
                <Button
                  variant="outline"
                  onClick={() => {
                    setOpenArchetypeModal({
                      attributes: JSON.stringify(formValues),
                      environments: selectedEnvs,
                    });
                  }}
                >
                  Save Archetype
                </Button>
              </PremiumTooltip>
            </Box>
          </Box>
        </Collapse>
        <Box mt="5">
          <Flex align="center" gap="2" mb="3">
            <Heading as="h4" size="sm" mb="0">
              Results{isNow ? "" : ` for ${evalDateStr}`}
            </Heading>
            <Tooltip
              body={
                <>
                  These results use the JS SDK, which supports the V2 hashing
                  algorithm. If you use one of the older or unsupported SDKs,
                  you may want to change the hashing algorithm of the experiment
                  to v1 to ensure accurate results.
                  <br />
                  <br />
                  The following SDK versions support V2 hashing:
                  <MinSDKVersionsList capability="bucketingV2" />
                </>
              }
            >
              <Flex style={{ color: "var(--amber-11)" }}>
                <FiAlertTriangle />
              </Flex>
            </Tooltip>
          </Flex>
          {showResults()}
        </Box>
      </Frame>
      {openArchetypeModal && (
        <>
          {hasArchetypeAccess ? (
            <ArchetypeAttributesModal
              close={async () => {
                mutateData();
                setOpenArchetypeModal(null);
              }}
              initialValues={openArchetypeModal}
              header="Save Archetype"
            />
          ) : (
            <ModalStandard
              trackingEventModalType=""
              open={true}
              header="Archetypes"
              close={() => setOpenArchetypeModal(null)}
              closeCta="Close"
            >
              Archetypes allow you to set up user attribute traits to test how
              features will be applied to your real users. This feature is part
              of our Pro or Enterprise plans.
            </ModalStandard>
          )}
        </>
      )}
    </>
  );
}
