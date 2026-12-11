import React, { useEffect, useMemo, useState } from "react";
import { FeatureInterface, FeatureTestResult } from "shared/types/feature";
import { filterEnvironmentsByFeature, stemRuleId } from "shared/util";
import { FaChevronRight } from "react-icons/fa";
import { ArchetypeInterface } from "shared/types/archetype";
import { FiAlertTriangle } from "react-icons/fi";
import { Box, Flex, Grid, Heading, Text } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useEnvironments } from "@/services/features";
import MultiSelectField from "@/ui/MultiSelectField";
import ValueDisplay from "@/components/Features/ValueDisplay";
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
import Switch from "@/ui/Switch";
import { coveragePercentFormatter } from "@/services/utils";
import styles from "./AssignmentTester.module.scss";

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
  const [expandResults, setExpandResults] = useState<number[]>([]);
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

    return (
      <Flex direction="column" gap="3">
        {displayResults.map((tr, i) => {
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
                r.id === tr.result?.ruleId ||
                stemRuleId(r.id || "") === lookupStem,
            );
          }
          let matchedRuleName = "";
          if (tr?.result?.source === "experiment") {
            const expName =
              tr.result?.experimentResult?.name ||
              tr?.result?.experiment?.key ||
              null;
            matchedRuleName =
              "Experiment" + (expName ? " (" + expName + ")" : "");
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
                debugLog.push(
                  `Rule ${n + 1}: Included user in experiment rule`,
                );
              } else if (reason === "Use default value") {
                debugLog.push(`No rules matched, using default value`);
              } else {
                debugLog.push(`Rule ${n + 1}: ${log[0]}`);
              }
            });
          }

          return (
            <Box key={i}>
              <div
                className={`appbox bg-light mb-0 ${styles.resultsBox} ${
                  tr?.enabled ? "" : styles.disabledResult
                }`}
              >
                <div className={`${styles.resultsHeader} border-bottom`}>
                  <span className="small text-muted">Environment: </span>
                  <strong>{tr.env}</strong>
                </div>
                <div className="px-3 pb-1">
                  <Flex align="start" gap="3" pt="3">
                    <Text color="gray" style={{ flexShrink: 0 }}>
                      Value served:
                    </Text>
                    {tr?.result?.value !== undefined ? (
                      <Box minWidth="0" flexGrow="1">
                        <ValueDisplay
                          value={
                            typeof tr.result.value === "string"
                              ? tr.result.value
                              : JSON.stringify(tr.result.value)
                          }
                          type={feature.valueType}
                        />
                      </Box>
                    ) : (
                      <strong>null</strong>
                    )}
                  </Flex>
                </div>
                {!tr?.enabled && (
                  <div className="px-3 pb-3">
                    <strong className="text-muted">Feature disabled</strong>
                  </div>
                )}
                {tr?.result && (
                  <>
                    <div className="px-3 pb-3">
                      <span className="mr-2 text-muted">Matched rule: </span>
                      <strong>{matchedRuleName}</strong>
                    </div>
                    <div
                      className="d-flex flex-row align-items-center justify-content-center align-content-center cursor-pointer"
                      onClick={() => {
                        if (expandResults.includes(i)) {
                          setExpandResults(
                            expandResults.filter((o) => o !== i),
                          );
                        } else {
                          setExpandResults([...expandResults, i]);
                        }
                      }}
                    >
                      <div className={styles.resultsExpand}>
                        <FaChevronRight
                          style={{
                            transform: `rotate(${
                              expandResults.includes(i) ? "270deg" : "90deg"
                            })`,
                          }}
                        />
                      </div>
                    </div>
                    {expandResults.includes(i) && (
                      <div className="p-3">
                        {debugLog && (
                          <div className="mb-3">
                            <h5>Log</h5>
                            <div className="bg-white border border-light rounded  p-3">
                              {debugLog.map((log, i) => (
                                <div className="my-2" key={i}>
                                  {log}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                        {tr?.result?.experimentResult && (
                          <div>
                            <h5>Experiment result</h5>
                            <Code
                              language="json"
                              code={JSON.stringify(
                                tr.result.experimentResult,
                                null,
                                2,
                              )}
                            />
                          </div>
                        )}
                        {tr?.result?.ruleId && (
                          <div>
                            <h5>Matched Rule</h5>
                            <Code
                              language="json"
                              code={JSON.stringify(matchedRule, null, 2)}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </>
                )}
              </div>
            </Box>
          );
        })}
      </Flex>
    );
  };

  return (
    <>
      <Flex
        align="start"
        justify="between"
        mb="5"
        gapX="5"
        gapY="3"
        wrap="wrap"
      >
        <Box flexGrow="1" flexBasis="240px">
          <Heading mb="1" size="4" as="h3">
            Simulate Feature Rules
          </Heading>
          <Text mb="0">
            Test how your rules will apply to users.{" "}
            <Tooltip body="Enter attributes and see how Growthbook would evaluate this feature for the different environments. Will use draft rules."></Tooltip>
          </Text>
        </Box>
        {(hasPrerequisites || hasScheduled) && (
          <Box flexShrink="1" minWidth="0">
            {hasPrerequisites && (
              <Flex align="center" mb="2" gapX="3" gapY="1" wrap="wrap">
                <span className="font-weight-bold">Prereq evaluation:</span>{" "}
                <span>
                  Top-level: <span className="text-success">pass</span>.
                </span>{" "}
                <span>
                  Rules:{" "}
                  {skipRulesWithPrerequisites ? (
                    <span className="text-danger">fail</span>
                  ) : (
                    <span className="text-success">pass</span>
                  )}
                  .
                </span>
              </Flex>
            )}
            <Flex align="center" gapX="4" gapY="2" wrap="wrap">
              {hasPrerequisites && (
                <Switch
                  label="Skip rules with prerequisite targeting"
                  id="skipRulesWithPrerequisites"
                  value={skipRulesWithPrerequisites}
                  onChange={(c) => setSkipRulesWithPrerequisites(c)}
                />
              )}
              {hasScheduled && (
                <Box>
                  <Flex align="center">
                    <label
                      className="small text-muted mr-2 mb-0 small text-muted text-ellipsis"
                      htmlFor="evalDate"
                      title="When there are scheduled rules, this date select lets you see what values the user will get."
                    >
                      Evaluation Date
                    </label>
                    <DatePicker
                      id="evalDate"
                      date={evalDate}
                      setDate={setEvalDate}
                      precision="date"
                      containerClassName="d-flex align-items-end mb-0"
                    />
                  </Flex>
                </Box>
              )}
            </Flex>
          </Box>
        )}
      </Flex>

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
        <Box>
          <Flex align="center" justify="between">
            <Heading as="h4" size="3" mb="0">
              Ad hoc attributes
            </Heading>
            <Button variant="ghost" onClick={() => setOpen(!open)}>
              <FaChevronRight
                style={{
                  transform: `rotate(${open ? "90deg" : "0deg"})`,
                }}
              />
            </Button>
          </Flex>
          {open && (
            <Grid columns={{ initial: "1", md: "2" }} gap="5" mt="3">
              <Box minWidth="0">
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
              <Box minWidth="0">
                <Flex align="center" justify="between" gap="2" mb="3">
                  <Heading as="h4" size="3" mb="0">
                    Results{isNow ? "" : ` for ${evalDateStr}`}
                  </Heading>
                  <Flex style={{ color: "var(--amber-11)" }}>
                    <Tooltip
                      body={
                        <>
                          These results use the JS SDK, which supports the V2
                          hashing algorithm. If you use one of the older or
                          unsupported SDKs, you may want to change the hashing
                          algorithm of the experiment to v1 to ensure accurate
                          results.
                          <br />
                          <br />
                          The following SDK versions support V2 hashing:
                          <MinSDKVersionsList capability="bucketingV2" />
                        </>
                      }
                    >
                      <FiAlertTriangle />
                    </Tooltip>
                  </Flex>
                </Flex>
                {showResults()}
              </Box>
            </Grid>
          )}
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
