import React, { useEffect, useMemo, useState } from "react";
import { FeatureInterface, FeatureTestResult } from "shared/types/feature";
import { filterEnvironmentsByFeature, stemRuleId } from "shared/util";
import { ArchetypeInterface } from "shared/types/archetype";
import { SavedGroupMetadata } from "shared/types/saved-group";
import { savedGroupIdsInTargeting } from "shared/sdk-versioning";
import { REMOTE_GROUP_IDS_ATTRIBUTE } from "shared/constants";
import { Box, Flex } from "@radix-ui/themes";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import { useAuth } from "@/services/auth";
import { useEnvironments } from "@/services/features";
import { ArchetypeValueDisplay } from "@/components/Features/ValueDisplay";
import RuleEnvironmentScopeField from "@/components/Features/RuleModal/EnvironmentScopeField";
import ArchetypeDetailsToggle from "@/components/Archetype/ArchetypeDetailsToggle";
import SetupFieldRow, {
  stacksSetupRows,
} from "@/components/Experiment/TabbedPage/SetupFieldRow";
import Code from "@/components/SyntaxHighlighting/Code";
import Tooltip from "@/components/Tooltip/Tooltip";
import ArchetypeAttributesModal from "@/components/Archetype/ArchetypeAttributesModal";
import ArchetypeResults from "@/components/Archetype/ArchetypeResults";
import AttributeForm from "@/components/Archetype/AttributeForm";
import RemoteSavedGroupsField from "@/components/Archetype/RemoteSavedGroupsField";
import useApi from "@/hooks/useApi";
import SectionFrame from "@/components/SectionFrame";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { useUser } from "@/services/UserContext";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import { useArchetype } from "@/hooks/useArchetype";
import DatePicker from "@/components/DatePicker";
import Button from "@/ui/Button";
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
}

export default function AssignmentTester({ feature, version, project }: Props) {
  const [open, setOpen] = useState(false);
  const [adHocOpen, setAdHocOpen] = useState(true);
  const [formValues, setFormValues] = useState({});
  const [results, setResults] = useState<null | FeatureTestResult[]>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [showRaw, setShowRaw] = useState(false);
  const [openArchetypeModal, setOpenArchetypeModal] =
    useState<null | Partial<ArchetypeInterface>>(null);
  const [skipRulesWithPrerequisites, setSkipRulesWithPrerequisites] =
    useState(false);
  const [evalDate, setEvalDate] = useState<Date | undefined>(new Date());
  const [selectedEnvs, setSelectedEnvs] = useState<string[]>([]);
  const [allEnvs, setAllEnvs] = useState(true);

  const allEnvironments = useEnvironments();
  const featureEnvironments = useMemo(
    () => filterEnvironmentsByFeature(allEnvironments, feature),
    [allEnvironments, feature],
  );

  // Remote groups' members can't be looked up here, so the simulated users
  // are in the ones picked, and no others
  const referencedGroupIds = useMemo(
    () => [...new Set((feature.rules ?? []).flatMap(savedGroupIdsInTargeting))],
    [feature.rules],
  );
  const metadataPath = referencedGroupIds.length
    ? `/saved-groups/metadata?ids=${encodeURIComponent(
        referencedGroupIds.join(","),
      )}`
    : "";
  const { data: groupMetadata } = useApi<{
    savedGroups: SavedGroupMetadata[];
  }>(metadataPath, { shouldRun: () => !!metadataPath });
  const remoteGroups = useMemo(
    () =>
      (groupMetadata?.savedGroups ?? [])
        .filter((g) => g.type === "remote")
        .map((g) => ({ id: g.id, name: g.groupName })),
    [groupMetadata],
  );
  const [pickedRemoteGroupIds, setPickedRemoteGroupIds] = useState<string[]>(
    [],
  );
  const remoteGroupIds = useMemo(
    () =>
      remoteGroups.length
        ? remoteGroups
            .map((g) => g.id)
            .filter((id) => pickedRemoteGroupIds.includes(id))
        : null,
    [remoteGroups, pickedRemoteGroupIds],
  );

  const { data, mutate: mutateData } = useArchetype({
    feature,
    version,
    project,
    skipRulesWithPrerequisites,
    remoteGroupIds,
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
        attributes: remoteGroupIds
          ? { ...formValues, [REMOTE_GROUP_IDS_ATTRIBUTE]: remoteGroupIds }
          : formValues,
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
    remoteGroupIds,
  ]);

  const showResults = () => {
    if (!results) {
      return <div>Add attributes to see results</div>;
    }

    const displayResults = !allEnvs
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
                    ArchetypeValueDisplay({ result: tr, feature, showDetails })
                  ) : (
                    <Text color="text-low">disabled</Text>
                  )}
                </TableCell>
              ))}
            </TableRow>
          </TableBody>
        </Table>
        {details.some(
          ({ tr }) => tr.result?.experimentResult || tr.result?.ruleId,
        ) && (
          <Box mt="3">
            <CollapseTrigger
              open={showRaw}
              onOpenChange={setShowRaw}
              caret="start"
            >
              <Text weight="medium">Raw JSON</Text>
            </CollapseTrigger>
            <Collapse open={showRaw}>
              <Flex direction="column" gap="5" pt="3">
                {details.map(({ tr, matchedRule }) =>
                  tr.result?.experimentResult || tr.result?.ruleId ? (
                    <Box key={tr.env}>
                      <Heading as="h5" size="sm" mb="2">
                        {tr.env}
                      </Heading>
                      <Flex direction="column" gap="3">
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
                    </Box>
                  ) : null,
                )}
              </Flex>
            </Collapse>
          </Box>
        )}
      </>
    );
  };

  return (
    <>
      <Box mt="2" mb="5">
        <Heading mb="1" size="md" as="h3">
          Simulate Feature Rules
        </Heading>
        <Text as="p">
          Test how your rules will apply to users{" "}
          <Tooltip body="Enter attributes and see how Growthbook would evaluate this feature for the different environments. Will use draft rules."></Tooltip>
        </Text>
      </Box>
      {(featureEnvironments.length > 1 ||
        hasPrerequisites ||
        hasScheduled ||
        remoteGroups.length > 0) && (
        <SectionFrame title="Evaluation Settings" compact mb="5">
          <Box {...stacksSetupRows}>
            {featureEnvironments.length > 1 && (
              <SetupFieldRow label="Environments">
                <RuleEnvironmentScopeField
                  label=""
                  environments={featureEnvironments}
                  allEnvironments={allEnvs}
                  setAllEnvironments={setAllEnvs}
                  selectedEnvironments={selectedEnvs}
                  setSelectedEnvironments={setSelectedEnvs}
                  disabledEnvironmentIds={featureEnvironments
                    .filter((e) => !feature.environmentSettings[e.id]?.enabled)
                    .map((e) => e.id)}
                  warnDisabled={false}
                  emptyWarning={null}
                  mb="0"
                />
              </SetupFieldRow>
            )}
            {hasScheduled && (
              <SetupFieldRow
                label="Evaluation date"
                htmlFor="evalDate"
                tooltip="Simulates the rules as scheduled on this date"
              >
                <DatePicker
                  id="evalDate"
                  date={evalDate}
                  setDate={setEvalDate}
                  precision="date"
                  containerClassName="mb-0"
                />
              </SetupFieldRow>
            )}
            {remoteGroups.length > 0 && (
              <SetupFieldRow
                label="Remote saved groups"
                tooltip="Members of remote groups can't be looked up here. Pick the groups the simulated users are in"
              >
                <RemoteSavedGroupsField
                  groups={remoteGroups}
                  value={pickedRemoteGroupIds}
                  setValue={setPickedRemoteGroupIds}
                />
              </SetupFieldRow>
            )}
            {hasPrerequisites && (
              <SetupFieldRow
                label="Prerequisites"
                content="control"
                labelAlign="center"
                tooltip="Prerequisite Feature Flags aren't evaluated here. This Feature Flag's own prerequisites are treated as passing, and so are its rules' prerequisites unless you skip those rules"
              >
                <Switch
                  label="Skip rules with prerequisite targeting"
                  id="skipRulesWithPrerequisites"
                  value={skipRulesWithPrerequisites}
                  onChange={(c) => setSkipRulesWithPrerequisites(c)}
                />
              </SetupFieldRow>
            )}
          </Box>
        </SectionFrame>
      )}

      <div>
        {data && data?.archetype.length > 0 && (
          <ArchetypeResults
            feature={feature}
            environmentIds={allEnvs ? null : selectedEnvs}
            archetype={data.archetype}
            featureResults={data.featureResults}
            onChange={() => mutateData()}
          />
        )}
      </div>

      <Box mt="6">
        <Flex>
          <CollapseTrigger
            caret="start"
            open={adHocOpen}
            onOpenChange={setAdHocOpen}
          >
            <Text size="lg" weight="semibold">
              Ad hoc attributes
            </Text>
          </CollapseTrigger>
        </Flex>
        <Collapse open={adHocOpen}>
          <Box mt="3">
            <AttributeForm
              attributeValues={formValues}
              onChange={(attrs) => {
                setFormValues(attrs);
              }}
              collapsible={{ open, setOpen }}
              footer={
                <PremiumTooltip commercialFeature="archetypes">
                  <Button
                    variant="outline"
                    onClick={() => {
                      setOpenArchetypeModal({
                        attributes: JSON.stringify(formValues),
                        environments: allEnvs ? [] : selectedEnvs,
                      });
                    }}
                  >
                    Save Archetype
                  </Button>
                </PremiumTooltip>
              }
            />
          </Box>
          {results && (
            <Flex justify="end" mt="4">
              <ArchetypeDetailsToggle
                showDetails={showDetails}
                setShowDetails={setShowDetails}
              />
            </Flex>
          )}
          <Box mt="3">{showResults()}</Box>
        </Collapse>
      </Box>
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
