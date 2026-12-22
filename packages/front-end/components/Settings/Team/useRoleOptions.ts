import {
  API_KEY_ROLE_IDS,
  RESERVED_ROLE_IDS,
  getRoleDisplayName,
} from "shared/permissions";
import { useUser } from "@/services/UserContext";
import useOrgLimits from "@/hooks/useOrgLimits";
import { GroupedValue, SingleValue } from "@/components/Forms/SelectField";

export default function useRoleOptions({
  includeAdminRole = false,
  includeProjectAdminRole = false,
  includeApiKeyRoles = false,
}: {
  includeAdminRole?: boolean;
  includeProjectAdminRole?: boolean;
  includeApiKeyRoles?: boolean;
} = {}): SingleValue[] | GroupedValue[] {
  const { roles, hasCommercialFeature, organization } = useUser();
  const { orgSupportsRoles } = useOrgLimits();

  const hasCustomRolesFeature = hasCommercialFeature("custom-roles");
  const deactivatedRoles = organization.deactivatedRoles || [];

  let roleOptions = [...roles];

  if (!hasCommercialFeature("no-access-role")) {
    roleOptions = roleOptions.filter((r) => r.id !== "noaccess");
  }
  if (!includeAdminRole) {
    roleOptions = roleOptions.filter((r) => r.id !== "admin");
  }
  if (!includeProjectAdminRole || !hasCommercialFeature("project-admin-role")) {
    roleOptions = roleOptions.filter((r) => r.id !== "gbDefault_projectAdmin");
  }
  // Like admin, SCIM is organization-wide, so it does nothing on a Project.
  if (!includeAdminRole || !hasCommercialFeature("scim")) {
    roleOptions = roleOptions.filter((r) => r.id !== "gbDefault_scim");
  }
  if (!includeApiKeyRoles) {
    roleOptions = roleOptions.filter((r) => !API_KEY_ROLE_IDS.includes(r.id));
  }
  if (hasCustomRolesFeature && deactivatedRoles.length) {
    roleOptions = roleOptions.filter((r) => !deactivatedRoles.includes(r.id));
  }
  if (includeAdminRole && !orgSupportsRoles()) {
    roleOptions = roleOptions.filter((r) => r.id === "admin");
  }

  const standard: SingleValue[] = [];
  const apiKeyOnly: SingleValue[] = [];
  const custom: SingleValue[] = [];

  roleOptions.forEach((r) => {
    const option = {
      label: getRoleDisplayName(r.id, organization),
      value: r.id,
    };
    if (API_KEY_ROLE_IDS.includes(r.id)) {
      apiKeyOnly.push(option);
    } else if (RESERVED_ROLE_IDS.includes(r.id)) {
      standard.push(option);
    } else if (hasCustomRolesFeature) {
      custom.push(option);
    }
  });

  const groups = [
    { label: "API keys only", options: apiKeyOnly },
    { label: "Standard", options: standard },
    { label: "Custom", options: custom },
  ].filter((group) => group.options.length);

  return groups.length > 1 ? groups : groups.flatMap((group) => group.options);
}
