import { HiBadgeCheck } from "react-icons/hi";
import {
  ExperimentMetricDefinition,
  isFactMetric,
  quantileMetricType,
} from "shared/experiments";
import React from "react";
import clsx from "clsx";
import { PiArrowSquareOut, PiFolderDuotone } from "react-icons/pi";
import { Box, Flex } from "@radix-ui/themes";
import { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import Badge from "@/ui/Badge";
import { useDefinitions } from "@/services/DefinitionsContext";
import Tooltip from "@/components/Tooltip/Tooltip";
import { getPercentileLabel } from "@/services/metrics";
import HelperText from "@/ui/HelperText";

export function PercentileLabel({
  metric,
}: {
  metric: ExperimentMetricDefinition;
}) {
  if (
    isFactMetric(metric) &&
    quantileMetricType(metric) &&
    metric.quantileSettings
  ) {
    return (
      <span className="ml-2 small text-muted">
        {getPercentileLabel(metric.quantileSettings.quantile)}
      </span>
    );
  }
  return null;
}

export function OfficialBadge({
  type,
  managedBy,
  disableTooltip,
  tooltip,
  usePortal,
  showOfficialLabel,
  color,
  leftGap,
  iconSize = "1em",
  ...marginProps
}: {
  type: string;
  managedBy?: "" | "config" | "api" | "admin" | "dbt" | "terraform";
  disableTooltip?: boolean;
  // Replaces the default "managed by the API" copy.
  tooltip?: React.ReactNode;
  // Needed when the badge sits inside a container that clips overflow.
  usePortal?: boolean;
  showOfficialLabel?: boolean;
  color?: string;
  leftGap?: boolean;
  // Smaller than the text beside a large heading.
  iconSize?: string;
} & MarginProps) {
  if (!managedBy) {
    if (leftGap)
      return (
        <Box
          display="inline-block"
          ml="1"
          style={{ width: 17 }}
          {...marginProps}
        />
      );
    return null;
  }

  return (
    // An mr given replaces the default gap, which Bootstrap marks important.
    <Box
      display="inline"
      className={clsx("text-purple", marginProps.mr === undefined && "mr-1")}
      {...marginProps}
    >
      <Tooltip
        usePortal={usePortal}
        body={
          disableTooltip ? (
            ""
          ) : tooltip ? (
            tooltip
          ) : (
            <>
              <h4 className="pb-1">
                <HiBadgeCheck
                  style={{
                    fontSize: "1.2em",
                    lineHeight: "1em",
                    marginTop: "-2px",
                    color: color || "var(--blue-11)",
                  }}
                />{" "}
                Official{" "}
                <span
                  style={{
                    textTransform: "capitalize",
                  }}
                >
                  {type}
                </span>
              </h4>
              {managedBy === "config" ? (
                <>
                  This {type} is managed in a <code>config.yml</code> file
                </>
              ) : managedBy === "admin" ? (
                <>
                  Only admins and people with the Manage Official Resources
                  policy can change this {type}
                </>
              ) : managedBy === "dbt" ? (
                <>
                  This {type} is managed in dbt and can&apos;t be changed here
                </>
              ) : managedBy === "terraform" ? (
                <>
                  This {type} is managed in Terraform and can&apos;t be changed
                  here
                </>
              ) : (
                <>
                  This {type} is managed through the API and can&apos;t be
                  changed here
                </>
              )}
            </>
          )
        }
      >
        <HiBadgeCheck
          style={{
            fontSize: iconSize,
            lineHeight: "1em",
            marginTop: "-2px",
            marginLeft: leftGap ? "4px" : "0px",
            color: color || "var(--blue-11)",
          }}
        />
        {showOfficialLabel ? (
          <span className="ml-1 badge badge-purple">Official</span>
        ) : null}
      </Tooltip>
    </Box>
  );
}

export default function MetricName({
  id,
  metric: _metric, // if provided, will be used instead of id
  disableTooltip,
  showOfficialLabel,
  showDescription,
  filterConversionWindowMetrics,
  isGroup,
  showGroupIcon = true,
  metrics,
  showLink,
  badgeColor,
  officialBadgePosition = "right",
  officialBadgeLeftGap = true,
  hideGroupTooltip = false,
}: {
  id?: string;
  metric?: ExperimentMetricDefinition;
  disableTooltip?: boolean;
  showOfficialLabel?: boolean;
  showDescription?: boolean;
  filterConversionWindowMetrics?: boolean;
  isGroup?: boolean;
  showGroupIcon?: boolean;
  metrics?: { metric: ExperimentMetricDefinition | null; joinable: boolean }[];
  // For a card that already lists the group's metrics.
  hideGroupTooltip?: boolean;
  showLink?: boolean;
  badgeColor?: string;
  officialBadgePosition?: "left" | "right";
  officialBadgeLeftGap?: boolean;
}) {
  const { getExperimentMetricById, getMetricGroupById } = useDefinitions();
  const metric = _metric ?? getExperimentMetricById(id ?? "");

  if (isGroup) {
    // check if this is a metric group:
    const metricGroup = getMetricGroupById(id ?? "");
    if (!metricGroup) {
      return <>{id}</>;
    }
    // Callers that know joinability pass it; otherwise list the group's own.
    const groupMetrics =
      metrics ??
      metricGroup.metrics.map((metricId) => ({
        metric: getExperimentMetricById(metricId),
        joinable: true,
      }));
    const allJoinable = groupMetrics.every((m) => m.joinable);
    const allNonConversionWindow = groupMetrics.every(
      (m) => m.metric?.windowSettings?.type !== "conversion",
    );

    const conversionWarning =
      !!filterConversionWindowMetrics && !allNonConversionWindow;
    const groupCount = (
      <Badge
        ml="1"
        size="xs"
        radius="full"
        variant="soft"
        color={!allJoinable ? "red" : conversionWarning ? "amber" : "gray"}
        label={String(metricGroup.metrics.length)}
      />
    );

    return (
      <Flex align="center">
        {showGroupIcon ? (
          <PiFolderDuotone
            className="mr-1"
            style={{ fontSize: "1.2em", lineHeight: "1em", marginTop: "-2px" }}
          />
        ) : null}
        {metricGroup.name}
        {hideGroupTooltip ? (
          groupCount
        ) : (
          <Tooltip
            body={
              <>
                {!allJoinable ? (
                  <div className="mb-2">
                    <HelperText status="error">
                      Includes metrics that are not joinable
                    </HelperText>
                  </div>
                ) : null}
                {conversionWarning ? (
                  <div className="mb-2">
                    <HelperText status="warning">
                      Includes metrics with conversion windows
                    </HelperText>
                  </div>
                ) : null}
                {groupMetrics.length > 0 ? (
                  <>
                    <div>Metrics in group:</div>
                    <ul className="ml-0 pl-3 mb-0">
                      {groupMetrics.map((m, i) => (
                        <li
                          key={i}
                          className={clsx({
                            "text-danger": !m.joinable,
                            "text-warning":
                              filterConversionWindowMetrics &&
                              m.metric?.windowSettings?.type === "conversion",
                          })}
                        >
                          {m.metric?.name}
                        </li>
                      ))}
                    </ul>
                  </>
                ) : null}
              </>
            }
          >
            {groupCount}
          </Tooltip>
        )}
        {showDescription && metricGroup.description ? (
          <span className="text-muted">
            {" "}
            —{" "}
            {metricGroup?.description.length > 50
              ? metricGroup?.description.substring(0, 50) + "..."
              : metricGroup?.description}
          </span>
        ) : null}
      </Flex>
    );
  }

  if (!metric) return null;

  return (
    <>
      <span
        style={{
          color: "var(--color-text-high)",
        }}
      >
        {officialBadgePosition === "left" ? (
          <OfficialBadge
            type="metric"
            managedBy={metric.managedBy || ""}
            disableTooltip={disableTooltip}
            showOfficialLabel={showOfficialLabel}
            color={badgeColor}
          />
        ) : null}
        {metric.name}
        {officialBadgePosition === "right" ? (
          <OfficialBadge
            type="metric"
            managedBy={metric.managedBy || ""}
            disableTooltip={disableTooltip}
            showOfficialLabel={showOfficialLabel}
            color={badgeColor}
            leftGap={officialBadgeLeftGap}
          />
        ) : null}
      </span>
      {showLink ? (
        <div className="mt-1 mb-2 small">
          <a
            href={`/${isFactMetric(metric) ? "fact-metrics" : "metric"}/${metric.id}`}
            target="_blank"
            className="link-purple"
            rel="noreferrer"
          >
            View details
            <PiArrowSquareOut className="ml-1" />
          </a>
        </div>
      ) : null}
      {showDescription && metric.description ? (
        <span className="text-muted">
          {" "}
          —{" "}
          {metric?.description.length > 50
            ? metric?.description.substring(0, 50) + "..."
            : metric?.description}
        </span>
      ) : (
        ""
      )}
    </>
  );
}
