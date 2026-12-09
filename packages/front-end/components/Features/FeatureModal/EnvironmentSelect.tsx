import { FC, useCallback, useEffect, useMemo, useRef } from "react";
import { Box } from "@radix-ui/themes";
import { Environment } from "shared/types/organization";
import { FeatureEnvironment } from "shared/types/feature";
import { filterProjectsByEnvironment } from "shared/util";
import RuleEnvironmentScopeField from "@/components/Features/RuleModal/EnvironmentScopeField";
import UIText from "@/ui/Text";

const EnvironmentSelect: FC<{
  environmentSettings: Record<string, Pick<FeatureEnvironment, "enabled">>;
  environments: Environment[];
  setValue: (env: Environment, enabled: boolean) => void;
  project?: string;
  // Whether an environment may be switched on, for the entity THIS form creates.
  // The rule differs per entity — a new flag takes create plus publish there, a
  // holdout takes publish — and hardcoding the flag rule here silently blocked
  // holdout users who hold no feature permissions. Defaults to permitted, so a
  // form that has no per-environment restriction needn't state one.
  canEnableEnvironment?: (environmentId: string) => boolean;
  isEditing?: boolean;
}> = ({
  environmentSettings,
  environments,
  canEnableEnvironment,
  setValue,
  project = "",
  isEditing = false,
}) => {
  const relevantEnvironments = useMemo(() => {
    if (!project) return environments;
    return environments.filter(
      (env) => filterProjectsByEnvironment([project], env).length > 0,
    );
  }, [environments, project]);

  const mayEnable = useCallback(
    (environmentId: string) =>
      canEnableEnvironment ? canEnableEnvironment(environmentId) : true,
    [canEnableEnvironment],
  );
  const environmentsUserCanAccess = useMemo(
    () => relevantEnvironments.filter((env) => mayEnable(env.id)),
    [relevantEnvironments, mayEnable],
  );

  const latestRef = useRef({ environments, environmentSettings, setValue });
  latestRef.current = { environments, environmentSettings, setValue };

  useEffect(() => {
    const { environments, environmentSettings, setValue } = latestRef.current;
    environments.forEach((env) => {
      const isRelevant = relevantEnvironments.some((e) => e.id === env.id);
      if (!isRelevant && environmentSettings[env.id]?.enabled) {
        setValue(env, false);
      }
    });
  }, [relevantEnvironments]);

  const isEnabled = (env: Environment) =>
    !!environmentSettings[env.id]?.enabled;
  const allEnvironments =
    environmentsUserCanAccess.length > 0 &&
    environmentsUserCanAccess.every(isEnabled);

  return (
    <Box mb="4">
      <RuleEnvironmentScopeField
        label="Include in SDK payloads"
        environments={relevantEnvironments}
        allEnvironments={allEnvironments}
        setAllEnvironments={(all) => {
          if (!all) return;
          environmentsUserCanAccess.forEach((env) => {
            if (!isEnabled(env)) setValue(env, true);
          });
        }}
        selectedEnvironments={relevantEnvironments
          .filter(isEnabled)
          .map((env) => env.id)}
        setSelectedEnvironments={(ids) => {
          relevantEnvironments.forEach((env) => {
            const on = ids.includes(env.id);
            if (on !== isEnabled(env) && mayEnable(env.id)) setValue(env, on);
          });
        }}
        lockedEnvironmentIds={relevantEnvironments
          .filter((env) => !mayEnable(env.id))
          .map((env) => env.id)}
        lockedMessage="You don't have permission to enable this environment."
        emptyWarning={null}
        pickTurnsOn
        defaultEnvironmentIds={environmentsUserCanAccess
          .filter((env) => env.defaultState ?? true)
          .map((env) => env.id)}
        helpText={
          isEditing ? null : (
            <UIText as="span" size="sm" color="text-mid">
              Initial state only, can be changed later
            </UIText>
          )
        }
      />
    </Box>
  );
};

export default EnvironmentSelect;
