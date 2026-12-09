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

// Cloud rolls the setting out behind a flag. An org that already turned it on
// always sees it, so it can turn it off again.
export function useShowProductAnalyticsSettings(): boolean {
  const { settings } = useUser();
  const flagOn = useFeatureIsOn<AppFeatures>(
    "product-analytics-result-retention-setting",
  );
  return (
    !isCloud() || flagOn || !!settings?.productAnalyticsResultRetentionEnabled
  );
}

export default function ProductAnalyticsSettings() {
  const { watch, setValue } =
    useFormContext<OrganizationSettingsWithMetricDefaults>();
  const canEdit = usePermissionsUtil().canManageOrgSettings();
  const [confirming, setConfirming] = useState(false);

  const setRetention = (value: boolean) =>
    setValue("productAnalyticsResultRetentionEnabled", value, {
      shouldDirty: true,
    });

  return (
    <SettingsGroup
      id="pa-retention"
      title="Result Retention"
      description="Query results can contain personal data. Your queries, charts, and dashboards are always kept."
      keywords="product analytics retention results delete personal data pii explorer dashboards custom sql reports"
    >
      <UnsavedMark name="productAnalyticsResultRetentionEnabled">
        <Checkbox
          id="toggle-productAnalyticsResultRetentionEnabled"
          label={`Remove query results after ${PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS} days`}
          description="Covers Explorer results, results stored for dashboard blocks, and Custom SQL Report rows. Removed results can't be recovered; run the query again to get fresh results."
          disabled={!canEdit}
          value={!!watch("productAnalyticsResultRetentionEnabled")}
          setValue={(value) => {
            if (value) setConfirming(true);
            else setRetention(false);
          }}
        />
      </UnsavedMark>
      {confirming && (
        <ConfirmDialog
          title="Remove Old Query Results?"
          content={`Once you save, results older than ${PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS} days are hidden across your organization right away, and the next daily run deletes them for good. Dashboard blocks and Custom SQL Reports show a notice until someone runs them again.`}
          yesText="Turn on"
          color="red"
          onConfirm={() => {
            setRetention(true);
            setConfirming(false);
          }}
          onCancel={() => setConfirming(false)}
        />
      )}
    </SettingsGroup>
  );
}
