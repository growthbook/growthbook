import { useMemo, ReactNode } from "react";
import { Box, Flex, IconButton } from "@radix-ui/themes";
import { MemberRoleWithProjects } from "shared/types/organization";
import {
  getRoleDisplayName,
  holdsGlobalAdmin,
  roleSupportsEnvLimit,
} from "shared/permissions";
import { PiTrash, PiInfo, PiPlus, PiPlusBold } from "react-icons/pi";
import { useUser } from "@/services/UserContext";
import { useDefinitions } from "@/services/DefinitionsContext";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Button from "@/ui/Button";
import SelectField from "@/components/Forms/SelectField";
import Tooltip from "@/ui/Tooltip";
import Badge from "@/ui/Badge";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import EnvironmentCell from "./EnvironmentCell";
import useRoleOptions from "./useRoleOptions";
import {
  ALL_PROJECTS,
  RoleRule,
  TeamRuleSource,
  fromRules,
  inertRules,
  newRule,
  toRules,
} from "./roleRules";

const WITH_FROM = ["4%", "24%", "30%", "16%", "21%", "5%"];
const WITHOUT_FROM = ["4%", "28%", "38%", "0%", "25%", "5%"];

const PLUS = (
  <Text color="text-low">
    <PiPlusBold size={11} />
  </Text>
);

export default function RoleRulesTable({
  value,
  setValue,
  teams = [],
  forApiKey = false,
  footerEnd,
}: {
  value: MemberRoleWithProjects;
  setValue: (value: MemberRoleWithProjects) => void;
  teams?: TeamRuleSource[];
  // An API key's project rules stay binding even over All Projects admin.
  forApiKey?: boolean;
  footerEnd?: ReactNode;
}) {
  const { organization, hasCommercialFeature } = useUser();
  const hasAdvancedPermissions = hasCommercialFeature("advanced-permissions");
  const { projects } = useDefinitions();

  const rules = useMemo(() => toRules(value, teams), [value, teams]);
  const adminEverywhere = !forApiKey && holdsGlobalAdmin(value, teams);
  const inert = useMemo(
    () => inertRules(rules, organization),
    [rules, organization],
  );

  // Rules in a group add together; a project group replaces the All Projects one.
  const groups = useMemo(() => {
    const scopes = [...new Set(rules.map((r) => r.project))].sort((a, b) =>
      a === ALL_PROJECTS ? -1 : b === ALL_PROJECTS ? 1 : 0,
    );
    return scopes.map((scope) => ({
      scope,
      rules: [
        ...rules.filter((r) => r.project === scope && r.source === "direct"),
        ...rules.filter((r) => r.project === scope && r.source === "team"),
      ],
    }));
  }, [rules]);

  // Nothing inherited means the column would say "This member" on every row.
  const showFrom = rules.some((r) => r.source === "team");
  const WIDTHS = showFrom ? WITH_FROM : WITHOUT_FROM;
  const columnCount = showFrom ? 6 : 5;

  // Drop env limits a role can't hold (e.g. left over after switching to Admin);
  // the Environments cell hides them, so they can't be cleared by hand.
  const commit = (next: RoleRule[]) =>
    setValue(
      fromRules(
        next.map((r) =>
          roleSupportsEnvLimit(r.role, organization)
            ? r
            : { ...r, environments: [], limitAccessByEnvironment: false },
        ),
        value,
      ),
    );
  const patch = (key: string, changes: Partial<RoleRule>) =>
    commit(rules.map((r) => (r.key === key ? { ...r, ...changes } : r)));

  const globalRoleOptions = useRoleOptions({
    includeAdminRole: true,
    includeApiKeyRoles: forApiKey,
  });
  const projectRoleOptions = useRoleOptions({
    includeProjectAdminRole: true,
    includeApiKeyRoles: forApiKey,
  });

  const projectLabel = (id: string) =>
    projects.find((p) => p.id === id)?.name ?? id;

  const usedScopes = new Set(groups.map((g) => g.scope));
  const unusedProjects = projects.filter((p) => !usedScopes.has(p.id));

  const addRule = (scope: string) =>
    commit([...rules, { ...newRule(), project: scope }]);

  const retargetGroup = (from: string, to: string) =>
    commit(
      rules.map((r) =>
        r.project === from && r.source === "direct" ? { ...r, project: to } : r,
      ),
    );

  const inertReason = (
    rule: RoleRule,
    reason?: "empty" | "rules" | "teams",
  ) => {
    const role = getRoleDisplayName(rule.role, organization);
    if (reason === "empty") {
      return `${role} grants no permissions at all. It does not take away anything the other rules grant.`;
    }
    const source =
      reason === "teams"
        ? "one of this member's teams"
        : "another rule in this group";
    const removable = rule.source === "direct" && !rule.isPrimary;
    return `Rules in a group add together, and everything ${role} grants is already granted by ${source}.${removable ? " Removing it would change nothing." : ""}`;
  };

  const renderRow = (rule: RoleRule, i: number) => {
    const fromTeam = rule.source === "team";

    return (
      <TableRow key={rule.key} style={{ verticalAlign: "middle" }}>
        <TableCell width={WIDTHS[0]}>{i > 0 && PLUS}</TableCell>
        <TableCell width={WIDTHS[1]}>
          {fromTeam ? (
            <Text>{getRoleDisplayName(rule.role, organization)}</Text>
          ) : (
            <SelectField
              value={rule.role}
              options={
                rule.project === ALL_PROJECTS
                  ? globalRoleOptions
                  : projectRoleOptions
              }
              onChange={(role) => patch(rule.key, { role })}
              sort={false}
              containerClassName="mb-0"
            />
          )}
        </TableCell>
        <TableCell width={WIDTHS[2]}>
          <EnvironmentCell
            role={rule.role}
            environments={rule.environments}
            limitAccessByEnvironment={rule.limitAccessByEnvironment}
            // Server-gated premium feature; read-only here when unlicensed.
            disabled={fromTeam || !hasAdvancedPermissions}
            onChange={(next) => patch(rule.key, next)}
          />
        </TableCell>
        {showFrom && (
          <TableCell width={WIDTHS[3]}>
            {fromTeam ? (
              <Tooltip
                content={`Inherited from the ${rule.teamName} team. Change it there.`}
              >
                <Link href="/settings/team#teams">{rule.teamName}</Link>
              </Tooltip>
            ) : (
              <Text color="text-low">This member</Text>
            )}
          </TableCell>
        )}
        <TableCell width={WIDTHS[4]}>
          <Flex align="center" gap="1" justify="end" wrap="wrap">
            {!forApiKey &&
              rule.project === ALL_PROJECTS &&
              rule.role === "admin" && (
                <Tooltip content="Admin already grants everything, so other global and Project roles have no effect.">
                  <Badge
                    color="gray"
                    variant="soft"
                    label={
                      <Flex align="center" gap="1">
                        <PiInfo /> Overrides all other roles
                      </Flex>
                    }
                  />
                </Tooltip>
              )}
            {inert.has(rule.key) && (
              <Tooltip content={inertReason(rule, inert.get(rule.key))}>
                <Badge
                  color="gray"
                  variant="soft"
                  label={
                    <Flex align="center" gap="1">
                      <PiInfo />{" "}
                      {inert.get(rule.key) === "empty"
                        ? "Grants nothing"
                        : "Already covered"}
                    </Flex>
                  }
                />
              </Tooltip>
            )}
          </Flex>
        </TableCell>
        <TableCell width={WIDTHS[5]}>
          <Flex align="center" justify="end">
            {!fromTeam && !rule.isPrimary && (
              <Tooltip content="Remove rule">
                <IconButton
                  variant="ghost"
                  color="red"
                  radius="full"
                  size="3"
                  style={{ margin: 0 }}
                  aria-label="Remove rule"
                  onClick={() =>
                    commit(rules.filter((r) => r.key !== rule.key))
                  }
                >
                  <PiTrash size={16} />
                </IconButton>
              </Tooltip>
            )}
          </Flex>
        </TableCell>
      </TableRow>
    );
  };

  const renderGroup = ({
    scope,
    rules: scopedRules,
  }: {
    scope: string;
    rules: RoleRule[];
  }) => {
    const isAllProjects = scope === ALL_PROJECTS;
    const editable = scopedRules.some((r) => r.source === "direct");

    return (
      <Box key={scope} mb="5">
        <Flex align="center" gap="2" mb="2" minHeight="32px">
          {isAllProjects || !editable ? (
            <Text weight="medium">
              {isAllProjects ? "All Projects" : projectLabel(scope)}
            </Text>
          ) : (
            <Box width="200px">
              <SelectField
                value={scope}
                options={[
                  { value: scope, label: projectLabel(scope) },
                  ...unusedProjects.map((p) => ({
                    value: p.id,
                    label: p.name,
                  })),
                ]}
                onChange={(next) => retargetGroup(scope, next)}
                sort={false}
                containerClassName="mb-0"
              />
            </Box>
          )}
          {!isAllProjects && (
            <Text size="sm" color="text-low">
              {adminEverywhere
                ? "Has no effect for a global Admin."
                : "Replaces the All Projects rules inside it"}
            </Text>
          )}
        </Flex>

        <Table variant="surface" layout="fixed">
          <TableHeader>
            <TableRow>
              <TableColumnHeader width={WIDTHS[0]} />
              <TableColumnHeader width={WIDTHS[1]}>Role</TableColumnHeader>
              <TableColumnHeader width={WIDTHS[2]}>
                Environments
              </TableColumnHeader>
              {showFrom && (
                <TableColumnHeader width={WIDTHS[3]}>From</TableColumnHeader>
              )}
              <TableColumnHeader width={WIDTHS[4]} />
              <TableColumnHeader width={WIDTHS[5]} />
            </TableRow>
          </TableHeader>
          <TableBody>
            {scopedRules.map(renderRow)}
            <TableRow style={{ verticalAlign: "middle" }}>
              <TableCell width={WIDTHS[0]}>{PLUS}</TableCell>
              <TableCell colSpan={columnCount - 1}>
                <Link weight="medium" onClick={() => addRule(scope)}>
                  Add role
                </Link>
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </Box>
    );
  };

  return (
    <Box>
      {groups.map(renderGroup)}
      <Flex align="center" gap="3">
        {unusedProjects.length > 0 && hasAdvancedPermissions && (
          <Tooltip
            content="Project overrides have no effect for a global Admin."
            enabled={adminEverywhere}
          >
            <span tabIndex={adminEverywhere ? 0 : undefined}>
              <Button
                variant="soft"
                icon={<PiPlus />}
                disabled={adminEverywhere}
                onClick={() => addRule(unusedProjects[0].id)}
              >
                Add Project override
              </Button>
            </span>
          </Tooltip>
        )}
        {footerEnd && <Box ml="auto">{footerEnd}</Box>}
      </Flex>
    </Box>
  );
}
