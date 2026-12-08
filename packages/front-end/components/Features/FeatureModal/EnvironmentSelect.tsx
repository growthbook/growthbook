import {
  FC,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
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
  const everyOn =
    relevantEnvironments.length > 0 && relevantEnvironments.every(isEnabled);
  // Keeps a list in view once it's picked or edited, even with every one on.
  const [specific, setSpecific] = useState(false);
  const allEnvironments = everyOn && !specific;
  const labelId = useId();

  return (
    <Box mb="4" role="group" aria-labelledby={labelId}>
      <Box id={labelId} mb="1">
        <UIText as="label" weight="semibold">
          Include in SDK payloads
        </UIText>
      </Box>

      {!isEditing && (
        <UIText as="div" size="sm" color="text-mid" mb="3">
          Initial state only, can be changed later.
        </UIText>
      )}

      <RuleEnvironmentScopeField
        collapsible={!isEditing}
        label=""
        environments={relevantEnvironments}
        allEnvironments={allEnvironments}
        setAllEnvironments={(all) => {
          setSpecific(!all);
          if (!all) return;
          environmentsUserCanAccess.forEach((env) => {
            if (!isEnabled(env)) setValue(env, true);
          });
        }}
        selectedEnvironments={relevantEnvironments
          .filter(isEnabled)
          .map((env) => env.id)}
        setSelectedEnvironments={(ids) => {
          setSpecific(true);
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
      />
    </Box>
  );
};

export default EnvironmentSelect;
