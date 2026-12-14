import React, { useEffect, useMemo, useState } from "react";
import { FeatureInterface, FeatureTestResult } from "shared/types/feature";
import { filterEnvironmentsByFeature, stemRuleId } from "shared/util";
import { FaChevronRight } from "react-icons/fa";
import { ArchetypeInterface } from "shared/types/archetype";
import { FiAlertTriangle } from "react-icons/fi";
import { Box, Flex, Heading, Text } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useEnvironments } from "@/services/features";
import MultiSelectField from "@/ui/MultiSelectField";
import ValueDisplay from "@/components/Features/ValueDisplay";
import Code from "@/components/SyntaxHighlighting/Code";
import Tooltip from "@/components/Tooltip/Tooltip";
import ArchetypeAttributesModal from "@/components/Archetype/ArchetypeAttributesModal";
import ArchetypeResults from "@/components/Archetype/ArchetypeResults";
import AttributeForm from "@/components/Archetype/AttributeForm";
import Modal from "@/components/Modal";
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
  const [hashSecureAttributes, setHashSecureAttributes] = useState(false);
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
    hashSecureAttributes,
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
    let cancelled = false;
    apiCall<{
      results: FeatureTestResult[];
    }>(`/feature/${feature.id}/${version}/eval`, {
      method: "POST",
      body: JSON.stringify({
        attributes: formValues,
        skipRulesWithPrerequisites,
        hashSecureAttributes,
        evalDate: evalDate?.toISOString() ?? new Date().toISOString(),
      }),
    })
      .then((data) => {
        if (!cancelled) setResults(data.results);
      })
      .catch((e) => console.error(e));
    return () => {
      cancelled = true;
    };
  }, [
    formValues,
    apiCall,
    feature,
    version,
    skipRulesWithPrerequisites,
    hashSecureAttributes,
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
      <div className="row">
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
            <div className={`col-12`} key={i}>
              <div
                className={`appbox bg-light ${styles.resultsBox} ${
                  tr?.enabled ? "" : styles.disabledResult
                }`}
              >
                <div className={`${styles.resultsHeader} border-bottom`}>
                  <span className="small text-muted">Environment: </span>
                  <strong>{tr.env}</strong>
                </div>
                <div className="px-3 pb-1">
                  <div className="row align-items-top pt-3">
                    <div className="col-auto">
                      <span className="text-muted">Value served:</span>
                    </div>
                    {tr?.result?.value !== undefined ? (
                      <div className="col">
                        <ValueDisplay
                          value={
                            typeof tr.result.value === "string"
                              ? tr.result.value
                              : JSON.stringify(tr.result.value)
                          }
                          type={feature.valueType}
                        />
                      </div>
                    ) : (
                      <strong>null</strong>
                    )}
                  </div>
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
                                <div className="row my-2" key={i}>
                                  <div className="col">{log}</div>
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
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <>
      <Flex align="start" justify="between" mb="5" gap="4">
        <Box flexShrink="1">
          <Heading mb="1" size="4" as="h3">
            Simulate Feature Rules
          </Heading>
          <Text mb="0">
            Test how your rules will apply to users.{" "}
            <Tooltip body="Enter attributes and see how Growthbook would evaluate this feature for the different environments. Will use draft rules."></Tooltip>
          </Text>
        </Box>
        {(hasPrerequisites || hasScheduled) && (
          <Box flexShrink="0">
            {hasPrerequisites && (
              <Flex align="center" justify="end" mb="2" gap="3">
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
            <Flex align="center">
              {hasPrerequisites && (
                <Switch
                  label="Skip rules with prerequisite targeting"
                  id="skipRulesWithPrerequisites"
                  value={skipRulesWithPrerequisites}
                  onChange={(c) => setSkipRulesWithPrerequisites(c)}
                />
              )}
              {hasScheduled && (
                <Box ml="2">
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

      <Switch
        mb="4"
        label="Simulate secure attribute hashing"
        description="Enter secure attributes exactly as your SDK receives them, including any hashes."
        value={hashSecureAttributes}
        onChange={setHashSecureAttributes}
      />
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
            <div>
              <div className="row">
                <div className="col-6">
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
                  <div className="mt-2">
                    <PremiumTooltip commercialFeature="archetypes">
                      <a
                        onClick={(e) => {
                          e.preventDefault();
                          setOpenArchetypeModal({
                            attributes: JSON.stringify(formValues),
                            environments: selectedEnvs,
                          });
                        }}
                        href="#"
                        className="btn btn-outline-primary"
                      >
                        Save Archetype
                      </a>
                    </PremiumTooltip>
                  </div>
                </div>
                <div className="mb-2 col-6" style={{ paddingTop: "13px" }}>
                  <h4>
                    Results{isNow ? " " : ` for ${evalDateStr}`}{" "}
                    <div className="text-warning float-right">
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
                    </div>
                  </h4>
                  {showResults()}
                </div>
              </div>
            </div>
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
            <Modal
              trackingEventModalType=""
              open={true}
              close={() => setOpenArchetypeModal(null)}
            >
              <div className="p-3">
                Archetypes allow you to set up user attribute traits to test how
                features will be applied to your real users. This feature is
                part of our Pro or Enterprise plans.
              </div>
            </Modal>
          )}
        </>
      )}
    </>
  );
}
