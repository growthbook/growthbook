import { useFormContext } from "react-hook-form";
import { PRODUCT_ANALYTICS_RESULT_RETENTION_DAYS } from "shared/constants";
import Checkbox from "@/ui/Checkbox";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import { OrganizationSettingsWithMetricDefaults } from "@/hooks/useOrganizationMetricDefaults";
import { SettingsGroup, UnsavedMark } from "./SettingsGroup";

export default function ProductAnalyticsSettings() {
  const { watch, setValue } =
    useFormContext<OrganizationSettingsWithMetricDefaults>();
  const canEdit = usePermissionsUtil().canManageOrgSettings();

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
          setValue={(value) =>
            setValue("productAnalyticsResultRetentionEnabled", value, {
              shouldDirty: true,
            })
          }
        />
      </UnsavedMark>
    </SettingsGroup>
  );
}
