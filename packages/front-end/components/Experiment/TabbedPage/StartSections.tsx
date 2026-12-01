import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { hasAttributeCondition } from "shared/experiments";
import { ReactNode, useState } from "react";
import { Box, Flex, Grid } from "@radix-ui/themes";
import { PiArrowSquareOut } from "react-icons/pi";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import PremiumCallout from "@/ui/PremiumCallout";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import Button from "@/ui/Button";
import EnableAutoExperimentDialog from "@/components/AutoExperiments/EnableAutoExperimentDialog";
import useAutoExperiments from "@/hooks/useAutoExperiments";
import HoldoutTrafficBreakdown from "@/components/Holdout/HoldoutTrafficBreakdown";
import ConditionDisplay from "@/components/Features/ConditionDisplay";
import SavedGroupTargetingDisplay from "@/components/Features/SavedGroupTargetingDisplay";
import { getNamespaceDisplayData } from "@/components/Features/NamespaceSelectorUtils";
import useOrgSettings from "@/hooks/useOrgSettings";
import { ReadOnlyChecklistRows } from "@/components/PreLaunchChecklist/PreLaunchChecklist";
import type { CheckListItem } from "@/components/PreLaunchChecklist/PreLaunchChecklistItems";
import { percentFormatter } from "./DecisionMakingSettings";
import { ServerChecklistItem } from "./startActions";
import { revisionHref } from "./draftPicks";
import { StartNotEnabled, StartUpgrade } from "./useStartGate";
import { PendingDraftFailure } from "./useStartExperiment";

const PENDING_DRAFT_FAILURE_LABELS: Record<
  PendingDraftFailure["reason"],
  MessageDescriptor
> = {
  "merge-conflict": msg`Merge conflict with live — open the draft to fix conflicts`,
  "needs-rebase": msg`Behind live, no conflicts — open the draft and rebase`,
  "needs-approval": msg`Awaiting approval`,
  "publish-error": msg`Publish failed unexpectedly`,
};

/** Label/value rows, such as when an experiment starts and ends. */
export function SummaryGrid({ children }: { children: ReactNode }) {
  return (
    <Grid columns="max-content minmax(0, 1fr)" gapX="4" gapY="2" align="start">
      {children}
    </Grid>
  );
}

export function SummaryRow({
  label,
  children,
  action = null,
}: {
  label: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <>
      <Text size="sm" color="text-mid">
        {label}
      </Text>
      <Flex justify="between" align="baseline" gap="3">
        <Text size="sm" color="text-high">
          {children}
        </Text>
        {action}
      </Flex>
    </>
  );
}

export function StartFailures({
  failures,
}: {
  failures: PendingDraftFailure[];
}) {
  const { i18n } = useLingui();
  if (!failures.length) return null;
  return (
    <Callout status="error" size="sm">
      <Text size="sm" weight="semibold" color="text-high">
        <Trans>Linked Feature Flag drafts that could not be published</Trans>
      </Text>
      <Flex direction="column" gap="2" mt="2">
        {failures.map((failure) => (
          <Flex
            key={`${failure.featureId}-${failure.revisionVersion}`}
            gap="2"
            align="baseline"
            wrap="wrap"
          >
            <Link
              href={revisionHref(failure.featureId, failure.revisionVersion)}
              target="_blank"
            >
              <Text size="sm" weight="semibold">
                {failure.featureId}
              </Text>
              <PiArrowSquareOut className="ml-1" />
            </Link>
            <Text size="sm" color="text-mid">
              {i18n._(PENDING_DRAFT_FAILURE_LABELS[failure.reason])}
            </Text>
          </Flex>
        ))}
      </Flex>
    </Callout>
  );
}

/** The To Do items the server refused the last start on, as it put them. */
export function StartChecklistFailures({
  items,
}: {
  items: ServerChecklistItem[];
}) {
  const { t } = useLingui();
  if (!items.length) return null;
  const blocking = items.some((item) => item.hardBlock);
  return (
    <Callout status={blocking ? "error" : "warning"} size="sm">
      <Text size="sm" weight="semibold" color="text-high">
        {blocking ? t`Must resolve` : t`Incomplete To Do items`}
      </Text>
      <Flex direction="column" gap="2" mt="2">
        {items.map((item, i) => (
          <Text key={`${item.key}:${i}`} size="sm" color="text-mid">
            {item.reason}
          </Text>
        ))}
      </Flex>
    </Callout>
  );
}

export function TargetingSummaryRow({
  label,
  inline = false,
  children,
}: {
  label: string;
  // Short enough to sit beside its label.
  inline?: boolean;
  children: ReactNode;
}) {
  return (
    <Flex
      direction={inline ? "row" : "column"}
      gap={inline ? "2" : "1"}
      align={inline ? "baseline" : "stretch"}
    >
      <Text size="md" weight="semibold" color="text-high">
        {label}:
      </Text>
      <Box>{children}</Box>
    </Flex>
  );
}

/** A holdout's traffic and targeting as it will start. */
export function StartSummary({
  experiment,
}: {
  experiment: ExperimentInterfaceStringDates;
}) {
  const { t } = useLingui();
  const { namespaces } = useOrgSettings();
  const latestPhase = experiment.phases.at(-1);
  if (!latestPhase) return null;
  const { coverage: namespaceCoverage, name: namespaceName } =
    getNamespaceDisplayData(latestPhase.namespace, namespaces);
  const coveragePercent = percentFormatter.format(namespaceCoverage);

  return (
    <Flex direction="column" gap="4">
      {latestPhase.namespace?.enabled ? (
        <TargetingSummaryRow label={t`Namespace`} inline>
          <Text>
            <Trans>
              {coveragePercent} of {namespaceName}
            </Trans>
          </Text>
        </TargetingSummaryRow>
      ) : null}
      <TargetingSummaryRow label={t`Traffic`}>
        <HoldoutTrafficBreakdown phase={latestPhase} />
      </TargetingSummaryRow>
      {hasAttributeCondition(latestPhase.condition) ? (
        <TargetingSummaryRow label={t`Attribute targeting`}>
          <ConditionDisplay condition={latestPhase.condition} />
        </TargetingSummaryRow>
      ) : null}
      {latestPhase.savedGroups?.length ? (
        <TargetingSummaryRow label={t`Saved Group targeting`}>
          <SavedGroupTargetingDisplay savedGroups={latestPhase.savedGroups} />
        </TargetingSummaryRow>
      ) : null}
    </Flex>
  );
}

const UPGRADE_REASONS: Record<StartUpgrade, MessageDescriptor> = {
  "visual-editor": msg`This experiment contains AI Visual Editor changes, which require a paid plan.`,
  redirects: msg`This experiment contains URL redirects, which require a paid plan.`,
};

export function StartUpgradeCallout({
  upgrade,
}: {
  upgrade: StartUpgrade | null;
}) {
  const { i18n } = useLingui();
  if (!upgrade) return null;
  return (
    <PremiumCallout
      commercialFeature={upgrade}
      id="start-experiment-modal"
      size="sm"
    >
      {i18n._(UPGRADE_REASONS[upgrade])}
    </PremiumCallout>
  );
}

const NOT_ENABLED_REASONS: Record<StartNotEnabled, MessageDescriptor> = {
  visualEditor: msg`This experiment contains AI Visual Editor changes, which are not enabled for your organization.`,
  urlRedirects: msg`This experiment contains URL redirects, which are not enabled for your organization.`,
  customJs: msg`This experiment contains custom JavaScript, which is not enabled for your organization.`,
  crossOriginRedirects: msg`This experiment contains a URL redirect to a different origin, which is not enabled for your organization.`,
};

export function StartNotEnabledCallout({
  notEnabled,
  project,
}: {
  notEnabled: StartNotEnabled | null;
  project?: string;
}) {
  const { i18n } = useLingui();
  const [open, setOpen] = useState(false);
  const { canManage } = useAutoExperiments();
  if (!notEnabled) return null;
  return (
    <>
      <Callout
        status="warning"
        size="sm"
        action={
          canManage ? (
            <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>
              <Trans>Enable</Trans>
            </Button>
          ) : undefined
        }
      >
        {i18n._(NOT_ENABLED_REASONS[notEnabled])}
        {canManage ? null : (
          <>
            {" "}
            <Trans>Ask an admin to enable this.</Trans>
          </>
        )}
      </Callout>
      {open ? (
        <EnableAutoExperimentDialog
          feature={notEnabled}
          project={project}
          close={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/** What blocks a start the viewer can't bypass, read only. */
export function StartBlockers({
  items,
  upgrade,
  notEnabled,
}: {
  items: CheckListItem[];
  upgrade: StartUpgrade | null;
  notEnabled: StartNotEnabled | null;
}) {
  const { i18n } = useLingui();
  return (
    <Flex direction="column" gap="2">
      <Text size="sm" weight="semibold" color="text-high">
        <Trans>Resolve before starting</Trans>
      </Text>
      {upgrade ? (
        <Text size="sm" color="text-mid">
          {i18n._(UPGRADE_REASONS[upgrade])}
        </Text>
      ) : null}
      {notEnabled ? (
        <Text size="sm" color="text-mid">
          {i18n._(NOT_ENABLED_REASONS[notEnabled])}
        </Text>
      ) : null}
      <ReadOnlyChecklistRows items={items} />
    </Flex>
  );
}
