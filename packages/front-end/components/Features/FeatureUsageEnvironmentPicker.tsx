import { Fragment } from "react";
import {
  Select,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
} from "@/ui/Select";
import Tooltip from "@/ui/Tooltip";
import useFeatureUsageSource from "./useFeatureUsageSource";

/**
 * Picks the one environment to read evaluations from, in one Data Source.
 * Environments are grouped under their Data Source's name only when that's
 * needed to tell which one is read: when an environment is in more than one,
 * or a Data Source's query can't filter environments and is offered as a
 * whole. Hidden when there's only one choice.
 */
export default function FeatureUsageEnvironmentPicker({
  source,
  size = "sm",
  triggerClassName,
  label,
  onChange,
}: {
  source: ReturnType<typeof useFeatureUsageSource>;
  size?: "sm" | "md";
  triggerClassName?: string;
  /** Shown above it, in place of a tooltip. */
  label?: string;
  /** Called after the user picks a different environment. */
  onChange?: () => void;
}) {
  const {
    datasource,
    environments,
    selectEnvironment,
    selectDataSource,
    environmentGroups,
  } = source;
  if (!datasource) return null;

  const groups = environmentGroups.map((g) => ({
    datasource: g.datasource,
    canFilterEnvironments: g.canFilterEnvironments,
    options: g.canFilterEnvironments
      ? g.environments.map((env) => ({
          value: `${g.datasource.id}:${env}`,
          label: env,
          select: () => selectEnvironment(env, g.datasource.id),
        }))
      : [
          {
            value: g.datasource.id,
            label: "All Environments",
            select: () => selectDataSource(g.datasource.id),
          },
        ],
  }));
  const options = groups.flatMap((g) => g.options);
  if (options.length < 2) return null;

  const labels = options.map((o) => o.label);
  const showDataSources =
    groups.length > 1 &&
    (groups.some((g) => !g.canFilterEnvironments) ||
      new Set(labels).size < labels.length);
  const value = environments.length
    ? `${datasource.id}:${environments[0]}`
    : datasource.id;

  const select = (
    <Select
      size={size}
      triggerClassName={triggerClassName}
      label={label}
      aria-label={label ? undefined : "Environment"}
      value={value}
      setValue={(v) => {
        const picked = options.find((o) => o.value === v);
        if (!picked || v === value) return;
        picked.select();
        onChange?.();
      }}
    >
      {groups.map((g, i) =>
        showDataSources ? (
          <Fragment key={g.datasource.id}>
            {i > 0 && <SelectSeparator />}
            <SelectGroup>
              <SelectLabel>{g.datasource.name}</SelectLabel>
              {g.options.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </Fragment>
        ) : (
          g.options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))
        ),
      )}
    </Select>
  );
  return label ? select : <Tooltip content="Environment">{select}</Tooltip>;
}
