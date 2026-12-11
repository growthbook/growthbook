import cronstrue from "cronstrue";
import React, { useState } from "react";
import { useFormContext } from "react-hook-form";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { Box } from "@radix-ui/themes";
import { useSettingsForm } from "@/components/GeneralSettings/SettingsFormProvider";
import Checkbox from "@/ui/Checkbox";
import { RESULTS_REDESIGN_FLAG } from "@/components/Experiment/ResultsRedesign";
import { hasFileConfig } from "@/services/env";
import { useUser } from "@/services/UserContext";
import Button from "@/ui/Button";
import Field from "@/components/Forms/Field";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import { AttributionModelTooltip } from "@/components/Experiment/AttributionModelTooltip";
import ExperimentCheckListModal from "@/components/Settings/ExperimentCheckListModal";
import RadioGroup from "@/ui/RadioGroup";
import { GBInfo } from "@/components/Icons";
import HelperText from "@/ui/HelperText";
import Text from "@/ui/Text";
import {
  SettingsField,
  SettingsGroup,
  UnsavedMark,
} from "@/components/GeneralSettings/SettingsGroup";
import AutoExperimentSettings from "@/components/AutoExperiments/AutoExperimentSettings";
import StickyBucketingSettings from "./StickyBucketingSettings";
import DecisionFrameworkSettings from "./DecisionFrameworkSettings";

export default function ExperimentSettings() {
  const { hasCommercialFeature } = useUser();
  // The setting only has an effect in the results redesign.
  const resultsRedesign = useFeatureIsOn(RESULTS_REDESIGN_FLAG);
  const form = useFormContext();
  const { defaultFor } = useSettingsForm();
  const cron = form.watch("updateSchedule.cron") || "";
  const cronString = cron
    ? `${cronstrue.toString(cron, { throwExceptionOnParseError: false, verbose: true })} (UTC time)`
    : "";

  const queryParams = new URLSearchParams(window.location.search);

  const [editChecklistOpen, setEditChecklistOpen] = useState(
    () => queryParams.get("editCheckListModal") || false,
  );

  const requireKeyExample = !!form.watch("experimentKeyRegexValidator");
  const srmThreshold = form.watch("srmThreshold");
  const srmHighlightColor =
    srmThreshold && (srmThreshold > 0.01 || srmThreshold < 0.001)
      ? "#B39F01"
      : "";
  const srmWarningMsg =
    srmThreshold && srmThreshold > 0.01
      ? "Thresholds above 0.01 may lead to many false positives, especially if you refresh results regularly."
      : srmThreshold && srmThreshold < 0.001
        ? "Thresholds below 0.001 may make it hard to detect imbalances without lots of traffic."
        : "";

  return (
    <>
      <SettingsGroup
        id="exp-launch"
        title="Launch Requirements"
        description="What experimenters must do before an experiment can launch."
        keywords="pre-launch checklist template tracking key regex naming duplicate"
      >
        <SettingsField
          label={
            <PremiumTooltip
              commercialFeature="custom-launch-checklist"
              premiumText="Custom pre-launch checklists are available to Enterprise customers"
            >
              Pre-launch checklist
            </PremiumTooltip>
          }
          help="Steps that must be completed before an experiment can launch."
        >
          <Button
            variant="soft"
            disabled={!hasCommercialFeature("custom-launch-checklist")}
            onClick={async () => {
              setEditChecklistOpen(true);
            }}
          >
            Edit checklist
          </Button>
        </SettingsField>

        <UnsavedMark name="requireExperimentTemplates">
          <Checkbox
            id="toggle-requireExperimentTemplates"
            label="Require experiment templates"
            description="New experiments must start from a template."
            disabled={!hasCommercialFeature("templates")}
            value={
              hasCommercialFeature("templates") &&
              form.watch("requireExperimentTemplates")
            }
            setValue={(v) => form.setValue("requireExperimentTemplates", v)}
          />
        </UnsavedMark>

        <UnsavedMark name="requireUniqueExperimentTrackingKeys">
          <Checkbox
            id="toggle-requireUniqueExperimentTrackingKeys"
            label="Require unique experiment keys"
            description="Block tracking keys that are already used by another experiment."
            value={form.watch("requireUniqueExperimentTrackingKeys")}
            setValue={(v) =>
              form.setValue("requireUniqueExperimentTrackingKeys", v)
            }
          />
        </UnsavedMark>

        <SettingsField
          name="experimentKeyRegexValidator"
          htmlFor="experimentKeyRegexValidator"
          label="Experiment key format (regex)"
          help="Tracking keys set in the app or API must match this pattern. Holdout keys and keys discovered in a Data Source are exempt."
        >
          <Field
            id="experimentKeyRegexValidator"
            containerClassName="mb-0"
            {...form.register("experimentKeyRegexValidator")}
            placeholder="^exp-\d{8}-.+$"
          />
        </SettingsField>

        <SettingsField
          name="experimentKeyExample"
          htmlFor="experimentKeyExample"
          label={
            <>
              Experiment key example
              {requireKeyExample && (
                <Text color="text-high" ml="1">
                  *
                </Text>
              )}
            </>
          }
          help="Shown when creating an experiment. Required when a key format is set, and must match it."
        >
          <Field
            id="experimentKeyExample"
            containerClassName="mb-0"
            required={requireKeyExample}
            {...form.register("experimentKeyExample")}
            placeholder="exp-20260101-checkout-cta"
          />
        </SettingsField>
      </SettingsGroup>

      <SettingsGroup
        id="exp-results"
        title="Results & Refresh"
        description="How often results update and how they're computed."
        keywords="auto-update refresh schedule cron data cutoff lag conversion window attribution dimensions slices import past experiments new metrics"
      >
        <SettingsField
          name={[
            "updateSchedule.type",
            "updateSchedule.hours",
            "updateSchedule.cron",
          ]}
          label="Auto-update frequency"
        >
          <RadioGroup
            disabled={hasFileConfig()}
            options={[
              {
                label: "Refresh results after a specified duration",
                value: "stale",
                description: (
                  <>
                    <Text as="p" mb="2">
                      Results refresh once they reach this age.
                    </Text>
                    <Field
                      size="md"
                      label="Refresh when"
                      append="hours old"
                      type="number"
                      style={{ width: "180px" }}
                      step={1}
                      min={1}
                      max={168}
                      disabled={
                        hasFileConfig() ||
                        form.watch("updateSchedule.type") !== "stale"
                      }
                      {...form.register("updateSchedule.hours")}
                    />
                  </>
                ),
              },
              {
                label: "Cron schedule",
                value: "cron",
                description: (
                  <>
                    <Text as="p" mb="2">
                      Enter a cron string to set the frequency. Minimum once an
                      hour.
                    </Text>
                    <Field
                      size="md"
                      disabled={
                        hasFileConfig() ||
                        form.watch("updateSchedule.type") !== "cron"
                      }
                      {...form.register("updateSchedule.cron")}
                      placeholder="0 */6 * * *"
                      helpText={<span className="ml-2">{cronString}</span>}
                    />
                  </>
                ),
              },
              {
                label: "Never",
                value: "never",
                description:
                  "Results won't refresh automatically, but can be updated manually.",
              },
            ]}
            gap="2"
            descriptionSize="md"
            value={form.watch("updateSchedule.type")}
            setValue={(v) => {
              form.setValue("updateSchedule.type", v);
              if (
                v !== "cron" &&
                form.watch("updateSchedule.analysisEndDateMode") === "fixedTime"
              ) {
                form.setValue("updateSchedule.analysisEndDateMode", "runTime");
              }
            }}
          />
        </SettingsField>

        {form.watch("updateSchedule.type") !== "never" && (
          <SettingsField
            name={[
              "updateSchedule.analysisEndDateMode",
              "updateSchedule.analysisEndDateLagHours",
              "updateSchedule.analysisEndDateTime",
            ]}
            label="Data cutoff for scheduled updates"
            help="If your data takes time to land in your Data Source, use these options so scheduled updates only include complete data. Manual updates always include all data."
          >
            <RadioGroup
              disabled={hasFileConfig()}
              options={[
                {
                  label: "When the update runs",
                  value: "runTime",
                },
                {
                  label: "Hours before the update runs",
                  value: "lag",
                  description: (
                    <Field
                      size="md"
                      append="hours"
                      type="number"
                      style={{ width: "180px" }}
                      step={1}
                      min={1}
                      max={168}
                      disabled={
                        hasFileConfig() ||
                        form.watch("updateSchedule.analysisEndDateMode") !==
                          "lag"
                      }
                      {...form.register(
                        "updateSchedule.analysisEndDateLagHours",
                        { valueAsNumber: true },
                      )}
                    />
                  ),
                },
                {
                  label: "Most recent time of day",
                  value: "fixedTime",
                  disabled: form.watch("updateSchedule.type") !== "cron",
                  description: (
                    <>
                      <Text as="p" mb="2">
                        Requires a cron schedule.
                      </Text>
                      <Field
                        size="md"
                        append="UTC"
                        type="time"
                        style={{ width: "180px" }}
                        disabled={
                          hasFileConfig() ||
                          form.watch("updateSchedule.analysisEndDateMode") !==
                            "fixedTime"
                        }
                        {...form.register("updateSchedule.analysisEndDateTime")}
                      />
                    </>
                  ),
                },
              ]}
              gap="2"
              descriptionSize="md"
              value={
                form.watch("updateSchedule.analysisEndDateMode") ?? "runTime"
              }
              setValue={(v) => {
                form.setValue("updateSchedule.analysisEndDateMode", v);
                if (
                  v === "fixedTime" &&
                  !form.watch("updateSchedule.analysisEndDateTime")
                ) {
                  form.setValue("updateSchedule.analysisEndDateTime", "00:00");
                }
              }}
            />
          </SettingsField>
        )}

        <UnsavedMark name="disableResultsUpdateForStoppedExperiments">
          <Checkbox
            id="toggle-disableResultsUpdateForStoppedExperiments"
            label="Disable updating results for stopped experiments"
            description={
              <>
                Once an experiment is stopped, this setting disables updates
                (overall and dimension breakdowns) to preserve the results at
                the time the experiment was stopped. Custom reports remain
                available for ad-hoc analysis. When on, you can set a grace
                period to allow updates for a period of time after stopping.
              </>
            }
            value={!!form.watch("disableResultsUpdateForStoppedExperiments")}
            setValue={(v) =>
              form.setValue("disableResultsUpdateForStoppedExperiments", v)
            }
          />
          {form.watch("disableResultsUpdateForStoppedExperiments") && (
            <Box ml="6" mt="3">
              <SettingsField
                name="disableResultsUpdateForStoppedExperimentGraceHours"
                htmlFor="settings-disableResultsUpdateForStoppedExperimentGraceHours"
                label="Grace period"
                help="How long results can still be updated after an experiment stops."
              >
                <Box width="150px">
                  <Field
                    id="settings-disableResultsUpdateForStoppedExperimentGraceHours"
                    size="md"
                    append="hours"
                    type="number"
                    step="any"
                    min={0}
                    containerClassName="mb-0"
                    disabled={hasFileConfig()}
                    placeholder="0"
                    {...form.register(
                      "disableResultsUpdateForStoppedExperimentGraceHours",
                      {
                        valueAsNumber: true,
                        min: 0,
                      },
                    )}
                  />
                </Box>
              </SettingsField>
            </Box>
          )}
        </UnsavedMark>

        <SettingsField
          name="newMetricsUpdateWindowHours"
          htmlFor="settings-newMetricsUpdateWindowHours"
          label="Update only new metrics when results are newer than"
          help="Applies to the Update button and to API updates that don't set a scope. Results' age is counted from their end date. Set 0 to always update all metrics."
        >
          <Box width="150px">
            <Field
              id="settings-newMetricsUpdateWindowHours"
              size="md"
              type="number"
              append="hours"
              step="any"
              min={0}
              containerClassName="mb-0"
              disabled={hasFileConfig()}
              placeholder={defaultFor("newMetricsUpdateWindowHours")}
              {...form.register("newMetricsUpdateWindowHours", {
                valueAsNumber: true,
                min: 0,
              })}
            />
          </Box>
        </SettingsField>

        <SettingsField
          name="attributionModel"
          label={
            <AttributionModelTooltip>
              Conversion windows <GBInfo />
            </AttributionModelTooltip>
          }
          help="Default for metrics that define a conversion window."
        >
          <RadioGroup
            options={[
              {
                label: "Respect conversion windows",
                value: "firstExposure",
                description:
                  "Count each user's metric values within the window after their first exposure.",
              },
              {
                label: "Ignore conversion windows",
                value: "experimentDuration",
                description:
                  "Count all metric values from first exposure until the experiment ends.",
              },
            ]}
            value={form.watch("attributionModel")}
            gap="2"
            descriptionSize="md"
            setValue={(v) => {
              form.setValue("attributionModel", v);
            }}
          />
        </SettingsField>

        <UnsavedMark name="excludeInProgressConversionsByDefault">
          <Checkbox
            id="toggle-excludeInProgressConversionsByDefault"
            label="Exclude in-progress conversions in new experiments"
            description="New experiments and Experiment Templates start with this on. Existing ones keep their own setting."
            value={!!form.watch("excludeInProgressConversionsByDefault")}
            setValue={(v) =>
              form.setValue("excludeInProgressConversionsByDefault", v)
            }
          />
        </UnsavedMark>

        <UnsavedMark name="disablePrecomputedDimensions">
          <Checkbox
            id="toggle-precomputed-dimensions"
            label={
              <PremiumTooltip
                commercialFeature="precomputed-dimensions"
                body={
                  <>
                    <p>
                      If your exposure queries have dimension columns, this will
                      pre-compute the breakdowns for those dimensions for faster
                      slicing-and-dicing in experiments.
                    </p>
                    <p>
                      This setting will also enable post-stratification, a
                      forthcoming variance reduction technique.
                    </p>
                  </>
                }
              >
                Pre-compute dimension breakdowns <GBInfo />
              </PremiumTooltip>
            }
            description="Compute dimension slices in the main analysis query for faster breakdowns. Costs more aggregation in each query. Doesn't apply to standalone unit dimensions."
            disabled={!hasCommercialFeature("precomputed-dimensions")}
            value={
              hasCommercialFeature("precomputed-dimensions") &&
              !form.watch("disablePrecomputedDimensions")
            }
            setValue={(v) => form.setValue("disablePrecomputedDimensions", !v)}
          />
        </UnsavedMark>

        {resultsRedesign ? (
          <UnsavedMark name="showExperimentResultsValues">
            <Checkbox
              id="toggle-showExperimentResultsValues"
              label="Show metric values in experiment results"
              description="Adds each variation's value beside its result by default. Anyone can change this for themselves under View Options on an experiment's results."
              value={form.watch("showExperimentResultsValues")}
              setValue={(v) => form.setValue("showExperimentResultsValues", v)}
            />
          </UnsavedMark>
        ) : null}

        <SettingsField
          name="pastExperimentsMinLength"
          htmlFor="settings-pastExperimentsMinLength"
          label="Minimum length for imported experiments"
          help="Past experiments from a Data Source that ran for fewer days are skipped on import."
        >
          <Box width="150px">
            <Field
              id="settings-pastExperimentsMinLength"
              size="md"
              type="number"
              append="days"
              step="1"
              min="0"
              max="31"
              containerClassName="mb-0"
              disabled={hasFileConfig()}
              placeholder={defaultFor("pastExperimentsMinLength")}
              {...form.register("pastExperimentsMinLength", {
                valueAsNumber: true,
                min: 0,
                max: 31,
              })}
            />
          </Box>
        </SettingsField>
      </SettingsGroup>

      <SettingsGroup
        id="exp-auto"
        title="AI Visual Editor and URL Redirects"
        description="Experiments that SDKs apply to your pages on their own."
        keywords="visual editor url redirect custom javascript js cross origin auto experiments security"
      >
        <AutoExperimentSettings />
      </SettingsGroup>

      <SettingsGroup
        id="exp-sticky"
        title="Sticky Bucketing"
        description="Keep users in the variation they first saw."
        keywords="sticky bucketing consistent assignment fallback attributes"
      >
        <StickyBucketingSettings />
      </SettingsGroup>

      <SettingsGroup
        id="exp-health"
        title="Health Checks"
        description="Checks that flag problems with traffic and assignment."
        keywords="health traffic query srm sample ratio mismatch multiple exposures cluster"
      >
        <UnsavedMark name="runHealthTrafficQuery">
          <Checkbox
            id="toggle-runHealthTrafficQuery"
            label="Run traffic query by default"
            description="Check traffic splits and health on every new analysis."
            value={form.watch("runHealthTrafficQuery")}
            setValue={(v) => form.setValue("runHealthTrafficQuery", v)}
          />
        </UnsavedMark>

        <SettingsField
          name="srmThreshold"
          htmlFor="settings-srmThreshold"
          label="SRM p-value threshold"
          help="Flag sample ratio mismatch below this p-value. Default is 0.001."
        >
          <Box width="150px">
            <Field
              id="settings-srmThreshold"
              size="md"
              type="number"
              step="0.001"
              style={{
                borderColor: srmHighlightColor,
                backgroundColor: srmHighlightColor
                  ? srmHighlightColor + "15"
                  : "",
              }}
              max="0.1"
              min="0.00001"
              containerClassName="mb-0"
              disabled={hasFileConfig()}
              placeholder={defaultFor("srmThreshold")}
              {...form.register("srmThreshold", {
                valueAsNumber: true,
                min: 0,
                max: 1,
              })}
            />
          </Box>
          {srmWarningMsg && (
            <HelperText status="warning" size="sm" mt="1">
              {srmWarningMsg}
            </HelperText>
          )}
        </SettingsField>

        <SettingsField
          name="multipleExposureMinPercent"
          htmlFor="settings-multipleExposureMinPercent"
          label="Multiple exposures warning"
          help="Warn when at least this share of users saw more than one variation."
        >
          <Box width="150px">
            <Field
              id="settings-multipleExposureMinPercent"
              size="md"
              type="number"
              step="1"
              min="0"
              max="100"
              append="%"
              containerClassName="mb-0"
              disabled={hasFileConfig()}
              placeholder={defaultFor("multipleExposureMinPercent")}
              {...form.register("multipleExposureMinPercent", {
                valueAsNumber: true,
                min: 0,
                max: 100,
              })}
            />
          </Box>
        </SettingsField>

        {hasCommercialFeature("cluster-experiments") ? (
          <SettingsField
            name="clusterIssueMinPercent"
            htmlFor="settings-clusterIssueMinPercent"
            label="Cluster experiment warning"
            help="Warn when at least this share of clusters saw more than one variation, or of units appeared in more than one cluster."
          >
            <Box width="150px">
              <Field
                id="settings-clusterIssueMinPercent"
                size="md"
                type="number"
                step="1"
                min="0"
                max="100"
                append="%"
                containerClassName="mb-0"
                disabled={hasFileConfig()}
                placeholder={defaultFor("clusterIssueMinPercent")}
                {...form.register("clusterIssueMinPercent", {
                  valueAsNumber: true,
                  min: 0,
                  max: 100,
                })}
              />
            </Box>
          </SettingsField>
        ) : null}
      </SettingsGroup>

      <SettingsGroup
        id="exp-decision"
        title={
          <PremiumTooltip commercialFeature="decision-framework">
            Experiment Decision Framework
          </PremiumTooltip>
        }
        description="Estimate experiment duration and make shipping recommendations from target minimum detectable effects."
        keywords="decision framework shipping recommendation mde minimum runtime decision criteria"
      >
        <DecisionFrameworkSettings />
      </SettingsGroup>

      <SettingsGroup
        id="exp-sharing"
        title="Public Sharing"
        description="Whether experiments and reports can be shared with people outside your organization."
        keywords="public share link anonymous login report"
      >
        <UnsavedMark name="disablePublicSharing">
          <Checkbox
            id="toggle-disablePublicSharing"
            label="Disable public sharing"
            description="Public links to experiments and reports stop working. Unchecking this restores them."
            value={!!form.watch("disablePublicSharing")}
            setValue={(v) => form.setValue("disablePublicSharing", v)}
          />
        </UnsavedMark>
      </SettingsGroup>

      {editChecklistOpen ? (
        <ExperimentCheckListModal close={() => setEditChecklistOpen(false)} />
      ) : null}
    </>
  );
}
