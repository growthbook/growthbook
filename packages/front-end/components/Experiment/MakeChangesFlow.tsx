import { UseFormReturn, useWatch } from "react-hook-form";
import {
  ExperimentInterfaceStringDates,
  ExperimentTargetingData,
} from "shared/types/experiment";
import { areVariationWeightsValid } from "shared/experiments";
import omit from "lodash/omit";
import isEqual from "lodash/isEqual";
import { Fragment, ReactNode, useEffect, useState } from "react";
import { Box } from "@radix-ui/themes";
import ReleaseChangesForm from "@/components/Experiment/ReleaseChangesForm";
import ModalPaged from "@/ui/Modal/Patterns/ModalPaged";
import TargetingInfo from "@/components/Experiment/TabbedPage/TargetingInfo";
import useOrgSettings from "@/hooks/useOrgSettings";
import track from "@/services/track";
import { variationWeightsTotalPercent } from "@/services/utils";
import RadioGroup, { RadioOptions } from "@/ui/RadioGroup";
import Callout from "@/ui/Callout";
import Checkbox from "@/ui/Checkbox";
import Text from "@/ui/Text";
import ModalWarningBanner from "@/components/Modal/ModalWarningBanner";
import TruncatedText from "@/ui/TruncatedText";
import TargetingForm from "./TargetingForm";

const listFormat = new Intl.ListFormat("en", { type: "conjunction" });

export type ChangeType =
  | "targeting"
  | "traffic"
  | "weights"
  | "namespace"
  | "advanced"
  | "phase";

export type ReleasePlan =
  | "new-phase"
  | "same-phase-sticky"
  | "same-phase-everyone"
  | "new-phase-block-sticky" //advanced only
  | "new-phase-same-seed" // available from "new phase" only
  | "";

export interface MakeChangesFlowProps {
  experiment: ExperimentInterfaceStringDates;
  attributeProjects?: string[] | null;
  form: UseFormReturn<ExperimentTargetingData>;
  // Loosely typed because `useForm` accepts a `DeepPartial<ExperimentTargetingData>`
  // and the namespace shape produced by `EditTargetingModal` doesn't always match
  // the strict `ExperimentTargetingData` shape (legacy vs. multi-range namespaces).
  defaultValues: Record<string, unknown>;
  // Receives the selected change type as the validation scope so the shared
  // submit handler only validates the fields this flow actually rendered.
  onSubmit: (scope?: ChangeType) => Promise<void>;
  close: () => void;
  canSubmit: boolean;
  conditionKey: number;
  setPrerequisiteTargetingSdkIssues: (v: boolean) => void;
}

export default function MakeChangesFlow({
  experiment,
  attributeProjects,
  form,
  defaultValues,
  onSubmit,
  close,
  canSubmit,
  conditionKey,
  setPrerequisiteTargetingSdkIssues,
}: MakeChangesFlowProps) {
  const [page, setPage] = useState("type");
  const [changeType, setChangeType] = useState<ChangeType | undefined>();
  const [releasePlan, setReleasePlan] = useState<ReleasePlan | undefined>();
  const [changesConfirmed, setChangesConfirmed] = useState(false);

  const isBandit = experiment.type === "multi-armed-bandit";
  // What serves the experiment, so it takes the change once it's published.
  const linkedFlags = experiment.linkedFeatures ?? [];
  const servedBy: ReactNode[] = [
    ...(linkedFlags.length === 1
      ? [
          <Fragment key="flag">
            the linked Feature Flag{" "}
            <TruncatedText
              weight="semibold"
              maxWidth={240}
              text={linkedFlags[0]}
            />
          </Fragment>,
        ]
      : linkedFlags.length
        ? [`the ${linkedFlags.length} linked Feature Flags`]
        : []),
    ...(experiment.hasVisualChangesets ? ["the AI Visual Editor changes"] : []),
    ...(experiment.hasURLRedirects ? ["the URL Redirects"] : []),
  ];

  // useWatch so that form.setValue calls from NamespaceSelector (a child)
  // trigger a re-render here. Control flags are excluded because they're
  // mutated programmatically by the change-type step, not by the user.
  const watchedValues = useWatch({ control: form.control });
  const pickForCompare = <T extends Record<string, unknown>>(v: T) =>
    omit(v, [
      "newPhase",
      "reseed",
      "bucketVersion",
      "minBucketVersion",
      // Picker view preference — must not arm the publish flow on its own.
      "attributeScopeAllProjects",
    ]);
  const hasChanges = !isEqual(
    pickForCompare(watchedValues),
    pickForCompare(defaultValues),
  );

  useEffect(() => {
    if (changeType !== "advanced") {
      form.reset();
    }
  }, [changeType, form]);

  useEffect(() => {
    if (page !== "review") {
      setReleasePlan(changeType === "phase" ? "new-phase" : "");
      setChangesConfirmed(false);
    }
  }, [changeType, page]);

  const submit = async () => {
    await onSubmit(changeType);
    track("edit-experiment-targeting", {
      type: changeType,
      action: releasePlan,
    });
  };

  return (
    <ModalPaged
      open={true}
      trackingEventModalType="make-changes"
      close={close}
      header={`Make ${isBandit ? "Bandit" : "Experiment"} Changes`}
      size="lg"
      cta="Publish changes"
      submit={submit}
      page={page}
      setPage={setPage}
      pages={[
        {
          id: "type",
          label: "Type of Changes",
          // Not held by a targeting blocker, so the changes page that fixes it
          // stays reachable.
          blocked: !changeType ? "Select a change type" : false,
          content: (
            <Box py="2">
              <ChangeTypeSelector
                experiment={experiment}
                changeType={changeType}
                setChangeType={setChangeType}
              />

              <Box mt="4">
                <Text as="div" weight="semibold" mb="2">
                  Current targeting and traffic (for reference)
                </Text>
                <TargetingInfo experiment={experiment} />
              </Box>
            </Box>
          ),
        },
        {
          id: "changes",
          label: "Make Changes",
          hidden: changeType === "phase",
          blocked: !hasChanges ? "Make a change to continue" : !canSubmit,
          content: (
            <TargetingForm
              experiment={experiment}
              attributeProjects={attributeProjects}
              form={form}
              changeType={changeType}
              conditionKey={conditionKey}
              setPrerequisiteTargetingSdkIssues={
                setPrerequisiteTargetingSdkIssues
              }
            />
          ),
        },
        {
          id: "review",
          label: "Review & Deploy",
          blocked: !releasePlan
            ? "Select a release plan"
            : !changesConfirmed
              ? 'Check "Confirm" to publish'
              : !canSubmit,
          content: (
            <div className="mt-2">
              <ReleaseChangesForm
                experiment={experiment}
                form={form}
                changeType={changeType}
                releasePlan={releasePlan}
                setReleasePlan={setReleasePlan}
              />
            </div>
          ),
          aboveFooterContent: (
            <ModalWarningBanner
              controls={
                <Box style={{ color: "var(--violet-11)" }}>
                  <Checkbox
                    value={changesConfirmed}
                    setValue={setChangesConfirmed}
                    label="Confirm"
                    weight="medium"
                    align="center"
                  />
                </Box>
              }
            >
              {servedBy.length ? (
                <>
                  Publishing applies immediately to{" "}
                  {listFormat
                    .formatToParts(servedBy.map((_, i) => String(i)))
                    .map((part, i) =>
                      part.type === "element" ? (
                        <Fragment key={i}>
                          {servedBy[Number(part.value)]}
                        </Fragment>
                      ) : (
                        part.value
                      ),
                    )}
                  .
                </>
              ) : (
                "Publishing applies immediately."
              )}
            </ModalWarningBanner>
          ),
        },
      ]}
    />
  );
}

function ChangeTypeSelector({
  experiment,
  changeType,
  setChangeType,
}: {
  experiment: ExperimentInterfaceStringDates;
  changeType?: ChangeType;
  setChangeType: (changeType: ChangeType) => void;
}) {
  const { namespaces } = useOrgSettings();

  const weights =
    experiment.phases[experiment.phases.length - 1]?.variationWeights;
  const invalidWeights =
    experiment.type !== "multi-armed-bandit" &&
    !!weights &&
    !areVariationWeightsValid(weights);

  const options: RadioOptions = [
    { label: "Start a new phase", value: "phase" },
    {
      label: "Saved Group, attribute, and prerequisite targeting",
      value: "targeting",
    },
    {
      label: "Namespace targeting",
      value: "namespace",
      disabled: !namespaces?.length,
    },
    { label: "Traffic percent", value: "traffic" },
    ...(experiment.type !== "multi-armed-bandit"
      ? [{ label: "Variation weights", value: "weights" }]
      : []),
    {
      label: "Advanced: multiple changes at once",
      value: "advanced",
      ...(experiment.type !== "multi-armed-bandit"
        ? {
            error: `When making multiple changes at the same time, it can be difficult to control for the impact of each change. 
              The risk of introducing experimental bias increases. Proceed with caution.`,
            errorLevel: "warning",
          }
        : {}),
    },
  ];

  return (
    <div>
      {invalidWeights && (
        <Callout status="warning" mb="4">
          The current variation weights add up to{" "}
          {variationWeightsTotalPercent(weights)}%, so SDKs ignore them and
          split traffic equally. Fix the weights to make other changes.
        </Callout>
      )}
      <h5>What do you want to change?</h5>
      <div className="mt-3">
        <RadioGroup
          value={changeType || ""}
          setValue={(v: ChangeType) => setChangeType(v)}
          options={options
            .filter((o) => !o.disabled)
            .map((o) =>
              !invalidWeights || ["weights", "advanced"].includes(o.value)
                ? o
                : {
                    ...o,
                    disabled: true,
                    disabledReason: "Fix the variation weights first.",
                  },
            )}
        />
      </div>
    </div>
  );
}
