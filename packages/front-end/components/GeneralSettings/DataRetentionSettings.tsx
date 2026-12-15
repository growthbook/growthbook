import { useState } from "react";
import { useFormContext } from "react-hook-form";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS } from "shared/constants";
import type { AppFeatures } from "shared/types/app-features";
import Checkbox from "@/ui/Checkbox";
import ConfirmDialog from "@/ui/ConfirmDialog";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { useUser } from "@/services/UserContext";
import { isCloud } from "@/services/env";
import { OrganizationSettingsWithMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import { SettingsGroup, UnsavedMark } from "./SettingsGroup";

const DAYS = PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS;

type RetentionSetting =
  | "productAnalyticsResultRetentionEnabled"
  | "aiChatRetentionEnabled";

const POLICIES: {
  setting: RetentionSetting;
  label: string;
  description: string;
  confirmTitle: string;
  confirmContent: string;
}[] = [
  {
    setting: "productAnalyticsResultRetentionEnabled",
    label: `Delete product analytics results after ${DAYS} days`,
    description:
      "Explorer, dashboard, and Custom SQL Report results. Queries and charts are kept.",
    confirmTitle: "Delete Old Results?",
    confirmContent: `Results older than ${DAYS} days are permanently deleted, starting with the next daily cleanup. Run a query again to get fresh results.`,
  },
  {
    setting: "aiChatRetentionEnabled",
    label: `Delete inactive AI chats after ${DAYS} days`,
    description: `Chats with no new messages for ${DAYS} days. In active chats, older AI replies are removed.`,
    confirmTitle: "Delete Inactive AI Chats?",
    confirmContent: `Chats with no new messages for ${DAYS} days are permanently deleted, starting with the next daily cleanup.`,
  },
];

// Cloud rolls the section out behind a flag. An org that already turned a
// policy on always sees it, so it can turn it off again.
export function useShowDataRetentionSettings(): boolean {
  const { settings } = useUser();
  const flagOn = useFeatureIsOn<AppFeatures>("data-retention-settings");
  return (
    !isCloud() ||
    flagOn ||
    !!settings?.productAnalyticsResultRetentionEnabled ||
    !!settings?.aiChatRetentionEnabled
  );
}

export default function DataRetentionSettings() {
  const { watch, setValue } =
    useFormContext<OrganizationSettingsWithMetricDefaults>();
  const canEdit = usePermissionsUtil().canManageOrgSettings();
  // The policy whose turn-on is waiting for confirmation
  const [confirming, setConfirming] = useState<RetentionSetting | null>(null);

  const setPolicy = (setting: RetentionSetting, value: boolean) =>
    setValue(setting, value, { shouldDirty: true });

  const pending = POLICIES.find((p) => p.setting === confirming) ?? null;

  return (
    <SettingsGroup
      id="retention-policies"
      title="Retention Policies"
      description="Product analytics queries can return raw data, including personal information. Off by default and applies to your whole organization."
      keywords="data retention product analytics results delete personal data pii explorer dashboards custom sql reports"
    >
      {POLICIES.map((policy) => (
        <UnsavedMark key={policy.setting} name={policy.setting}>
          <Checkbox
            id={`toggle-${policy.setting}`}
            label={policy.label}
            description={policy.description}
            disabled={!canEdit}
            value={!!watch(policy.setting)}
            setValue={(value) => {
              // Only turning a policy on needs confirming
              if (value) setConfirming(policy.setting);
              else setPolicy(policy.setting, false);
            }}
          />
        </UnsavedMark>
      ))}
      {pending && (
        <ConfirmDialog
          title={pending.confirmTitle}
          content={pending.confirmContent}
          yesText="Turn on"
          color="red"
          onConfirm={() => {
            setPolicy(pending.setting, true);
            setConfirming(null);
          }}
          onCancel={() => setConfirming(null)}
        />
      )}
    </SettingsGroup>
  );
}
