import { FeatureInterface } from "shared/types/feature";
import React, { forwardRef, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { HoldoutInterface } from "shared/validators";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { MinimalFeatureRevisionInterface } from "shared/types/feature-revision";
import { PiArrowBendRightDown } from "react-icons/pi";
import {
  filterEnvironmentsByFeature,
  getEnabledHoldoutEnvironments,
  getHoldoutSizes,
} from "shared/util";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import { LockedRowMenu } from "@/components/Features/ScheduleLock";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useExperimentStatusIndicator } from "@/hooks/useExperimentStatusIndicator";
import { getHoldoutRuleId, useEnvironments } from "@/services/features";
import Badge from "@/ui/Badge";
import RuleEnvScopeBadges from "@/components/Features/RuleEnvScopeBadges";
import RuleCard, {
  RuleCardSideColor,
  RuleEditButton,
  RuleHeaderControls,
  ruleHeaderRowClass,
  RuleIdLine,
  ruleRowMenuClass,
} from "@/components/Features/RuleCard";
import AddRuleBelow, {
  addRuleBelowAreaClass,
} from "@/components/Features/AddRuleBelow";
import useApi from "@/hooks/useApi";
import Callout from "@/ui/Callout";
import {
  DropdownMenu,
  DropdownMenuGroup,
  DropdownMenuItem,
  MoreMenuTrigger,
} from "@/ui/DropdownMenu";
import RemoveFromHoldoutModal from "./RemoveFromHoldoutModal";
import AddToHoldoutModal from "./AddToHoldoutModal";
import HoldoutSummary from "./HoldoutSummary";
import RuleField, { TargetingField } from "./RuleField";

interface Props {
  feature: FeatureInterface;
  revisionList: MinimalFeatureRevisionInterface[];
  mutate: () => void;
  setRuleModal: () => void;
  setVersion: (version: number) => void;
  isDeleted?: boolean;
  // The current draft adds this holdout; it goes live when the draft publishes.
  isPendingAdd?: boolean;
  isLocked?: boolean;
  // Its id under the title, as other rules show theirs.
  showRuleIds?: boolean;
  // Shows the menu disabled rather than hiding it.
  lockedBySchedule?: boolean;
  // Per-env tab passes its env id so the badge sorts current env first;
  // omitted in the All-Environments view.
  currentEnvironment?: string;
  // Undefined when rules can't be added.
  onAddBelow?: (cardNumber: number) => void;
}

// eslint-disable-next-line
export const HoldoutRule = forwardRef<HTMLDivElement, Props>(
  (
    {
      feature,
      revisionList,
      setRuleModal,
      mutate,
      setVersion,
      isDeleted = false,
      isPendingAdd = false,
      isLocked = false,
      showRuleIds = false,
      lockedBySchedule = false,
      currentEnvironment,
      onAddBelow,
      ...props
    },
    ref,
  ) => {
    const [dropdownOpen, setDropdownOpen] = useState(false);
    const [removeModal, setRemoveModal] = useState(false);
    const [reEnableModal, setReEnableModal] = useState(false);

    const { data } = useApi<{
      holdout: HoldoutInterface;
      experiment: ExperimentInterfaceStringDates;
      envs: string[];
    }>(`/holdout/${feature.holdout?.id}?summary=1`, {
      shouldRun: () => !!feature.holdout?.id,
    });

    const permissionsUtil = usePermissionsUtil();

    const allEnvironments = useEnvironments();
    const environments = filterEnvironmentsByFeature(allEnvironments, feature);

    const getStatusIndicator = useExperimentStatusIndicator();
    const holdout = data?.holdout;
    const holdoutExperiment = data?.experiment;

    if (!holdout || !holdoutExperiment) return null;

    // Holdout env scope lives on the holdout itself (not the feature link).
    // Show envs where the holdout is enabled as active, the rest as inactive.
    const activeHoldoutEnvIds = getEnabledHoldoutEnvironments(
      holdout.environmentSettings,
    );

    // The phase the payload sends.
    const phase = holdoutExperiment.phases[0];
    const status = getStatusIndicator(holdoutExperiment);

    const canEdit = permissionsUtil.canEditFeatureDrafts(feature);
    // The payload carries the holdout's rule only where the holdout runs.
    const inPayload =
      !isDeleted &&
      (currentEnvironment
        ? activeHoldoutEnvIds.includes(currentEnvironment)
        : activeHoldoutEnvIds.length > 0);

    const isInactive =
      !isDeleted &&
      (holdoutExperiment.status === "stopped" || holdoutExperiment.archived);

    const sideColor: RuleCardSideColor = isDeleted
      ? "removed"
      : isInactive
        ? "skipped"
        : "active";

    return (
      <Box
        {...props}
        ref={ref}
        className={addRuleBelowAreaClass}
        style={{ margin: -1 }}
      >
        <RuleCard
          index={1}
          sideColor={sideColor}
          header={
            <Flex
              justify="between"
              align="start"
              gap="3"
              style={{ maxWidth: "100%" }}
            >
              <Box style={{ flex: "0 1 auto", minWidth: 0 }}>
                <Flex
                  align="center"
                  gap="2"
                  wrap="wrap"
                  className={ruleHeaderRowClass}
                >
                  <Heading as="h4" size="sm" weight="medium" mb="0">
                    <>
                      Holdout:{" "}
                      <Link
                        href={`/holdout/${feature.holdout?.id}`}
                        style={{ marginRight: "var(--space-2)" }}
                      >
                        {holdout.name}
                      </Link>
                    </>
                  </Heading>
                  {/* Its status alone, as the experiment page shows a holdout's. */}
                  {!isDeleted && (
                    <Badge
                      label={status.status}
                      color={status.color}
                      variant="soft"
                      radius="full"
                    />
                  )}
                </Flex>
                {showRuleIds && inPayload ? (
                  <RuleIdLine id={getHoldoutRuleId(feature.id, holdout.id)} />
                ) : null}
              </Box>

              <Flex
                align="center"
                gap="3"
                flexShrink="0"
                className={ruleHeaderRowClass}
              >
                {isInactive && (
                  <Badge
                    color="amber"
                    label={
                      <>
                        <PiArrowBendRightDown />
                        Skipped
                      </>
                    }
                  />
                )}

                {canEdit && !isLocked && !isDeleted ? (
                  <RuleEditButton
                    label="Edit holdout"
                    onClick={() => setRuleModal()}
                  />
                ) : null}
                <RuleHeaderControls>
                  {canEdit && lockedBySchedule ? (
                    <LockedRowMenu className={ruleRowMenuClass} />
                  ) : null}
                  {canEdit && !isLocked && (
                    <DropdownMenu
                      trigger={
                        <MoreMenuTrigger
                          label="Holdout actions"
                          className={ruleRowMenuClass}
                        />
                      }
                      open={dropdownOpen}
                      onOpenChange={setDropdownOpen}
                      menuPlacement="end"
                      variant="soft"
                    >
                      <DropdownMenuGroup>
                        {!isDeleted ? (
                          <DropdownMenuItem
                            onClick={() => {
                              setDropdownOpen(false);
                              setRuleModal();
                            }}
                          >
                            Edit holdout
                          </DropdownMenuItem>
                        ) : null}
                        {isDeleted ? (
                          <DropdownMenuItem
                            onClick={() => {
                              setDropdownOpen(false);
                              setReEnableModal(true);
                            }}
                          >
                            Re-enable holdout
                          </DropdownMenuItem>
                        ) : (
                          <DropdownMenuItem
                            color="red"
                            onClick={() => {
                              setDropdownOpen(false);
                              setRemoveModal(true);
                            }}
                          >
                            Remove from holdout
                          </DropdownMenuItem>
                        )}
                      </DropdownMenuGroup>
                    </DropdownMenu>
                  )}
                </RuleHeaderControls>
              </Flex>
            </Flex>
          }
        >
          <RuleField label="Environments">
            <RuleEnvScopeBadges
              activeEnvironmentIds={activeHoldoutEnvIds}
              environments={environments}
              currentEnvironment={currentEnvironment}
              my="0"
            />
          </RuleField>
          <Box style={{ opacity: isInactive ? 0.6 : 1 }}>
            {isDeleted ? (
              <Callout status="error" size="sm">
                This feature has been removed from the holdout in the current
                draft. Publish or discard the draft to resolve.
              </Callout>
            ) : isPendingAdd ? (
              <Callout status="info" size="sm">
                This feature will be added to the holdout when the current draft
                is published. Discard the draft to cancel.
              </Callout>
            ) : holdoutExperiment.status === "stopped" ? (
              <Callout status="info">
                This Holdout is stopped and this rule will be skipped.{" "}
                <Link href={`/holdout/${holdout.id}#results`}>
                  View results
                </Link>
              </Callout>
            ) : null}
          </Box>
          {!isInactive && !isDeleted && (
            <Box style={{ opacity: isInactive ? 0.6 : 1 }} mt="3">
              <TargetingField
                condition={phase.condition}
                savedGroups={phase.savedGroups}
                prerequisites={phase.prerequisites}
              />
              <HoldoutSummary
                feature={feature}
                value={feature.holdout?.value || ""}
                hashAttribute={holdoutExperiment.hashAttribute || ""}
                holdoutSize={getHoldoutSizes(phase).holdoutSize}
                environment={currentEnvironment}
              />
            </Box>
          )}
        </RuleCard>
        {onAddBelow ? <AddRuleBelow position={1} onClick={onAddBelow} /> : null}
        {removeModal && (
          <RemoveFromHoldoutModal
            feature={feature}
            revisionList={revisionList}
            close={() => setRemoveModal(false)}
            mutate={mutate}
            setVersion={setVersion}
          />
        )}
        {reEnableModal && (
          <AddToHoldoutModal
            feature={feature}
            revisionList={revisionList}
            close={() => setReEnableModal(false)}
            mutate={mutate}
            setVersion={setVersion}
          />
        )}
      </Box>
    );
  },
);
