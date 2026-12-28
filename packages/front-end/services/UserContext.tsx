import { TeamInterface } from "shared/types/team";
import {
  EnvScopedPermission,
  GlobalPermission,
  ExpandedMember,
  OrganizationInterface,
  OrganizationSettings,
  Permission,
  Role,
  ProjectScopedPermission,
  UserPermissions,
  GetOrganizationResponse,
  OrganizationUsage,
} from "shared/types/organization";
import type {
  AccountPlan,
  CommercialFeature,
  LicenseInterface,
  SubscriptionInfo,
} from "shared/enterprise";
import { SSOConnectionInterface } from "shared/types/sso-connection";
import { useRouter } from "next/router";
import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import {
  setUser as sentrySetUser,
  setTag as sentrySetTag,
} from "@sentry/nextjs";
import { GROWTHBOOK_SECURE_ATTRIBUTE_SALT } from "shared/constants";
import {
  Permissions,
  hasSuperAdminPermission,
  userHasPermission,
} from "shared/permissions";
import { getValidDate } from "shared/dates";
import sha256 from "crypto-js/sha256";
import Cookies from "js-cookie";
import {
  AgreementType,
  SdkPayloadSizeAlert,
  SuperAdmin,
} from "shared/validators";
import { AIProvider, STTModel } from "shared/ai";
import { NonJsonResponseError } from "shared/util";
import { z } from "zod";
import { getOwnerDisplay as getOwnerDisplayName } from "@/services/owners";
import {
  getGrowthBookBuild,
  getSuperadminDefaultRole,
  hasFileConfig,
  isCloud,
  isMultiOrg,
  isSentryEnabled,
  usingSSO,
} from "@/services/env";
import useApi from "@/hooks/useApi";
import { useAuth, UserOrganizations } from "@/services/auth";
import { ApiCallError } from "@/services/apiCallError";
import { getJitsuClient, trackPageView } from "@/services/track";
import { getOrGeneratePageId, growthbook } from "@/services/utils";

export interface PermissionFunctions {
  check(permission: GlobalPermission): boolean;
  check(
    permission: EnvScopedPermission,
    project: string[] | string | undefined,
    envs: string[],
  ): boolean;
  check(
    permission: ProjectScopedPermission,
    project: string[] | string | undefined,
  ): boolean;
}

export type Team = Omit<TeamInterface, "members"> & {
  members?: ExpandedMember[];
};

interface RefreshOrganizationOptions {
  forceLicenseRefresh?: boolean;
}

export const DEFAULT_PERMISSIONS: Record<GlobalPermission, boolean> = {
  createDimensions: false,
  createPresentations: false,
  createMetricGroups: false,
  viewApiKeys: false,
  createApiKeys: false,
  editApiKeys: false,
  deleteApiKeys: false,
  managePersonalAccessTokens: false,
  manageBilling: false,
  manageNamespaces: false,
  manageNorthStarMetric: false,
  manageTags: false,
  manageTeam: false,
  manageScim: false,
  manageIntegrations: false,
  organizationSettings: false,
  superDeleteReport: false,
  viewAuditLog: false,
  readData: false,
  manageCustomRoles: false,
  manageCustomFields: false,
  manageDecisionCriteria: false,
};

export interface UserContextValue {
  ready?: boolean;
  userId?: string;
  name?: string;
  pylonHmacHash?: string;
  email?: string;
  superAdmin?: SuperAdmin;
  npsSurveyAt?: string;
  accountCreatedAt?: string;
  npsSurveyEnabled?: boolean;
  license?: Partial<LicenseInterface> | null;
  installationName?: string;
  subscription: SubscriptionInfo | null;
  user?: ExpandedMember;
  users: Map<string, ExpandedMember>;
  getUserDisplay: (id: string, fallback?: boolean) => string;
  getOwnerDisplay: (owner: string | undefined) => string;
  updateUser: () => Promise<void>;
  refreshOrganization: (options?: RefreshOrganizationOptions) => Promise<void>;
  permissions: Record<GlobalPermission, boolean> & PermissionFunctions;
  settings: OrganizationSettings;
  enterpriseSSO?: Partial<SSOConnectionInterface> | null;
  accountPlan?: AccountPlan;
  effectiveAccountPlan?: AccountPlan;
  licenseError: string;
  commercialFeatures: CommercialFeature[];
  organization: Partial<OrganizationInterface>;
  // Whether this org gets the new app shell; null until the org loads.
  newAppShell: boolean | null;
  agreements?: AgreementType[];
  // AI providers with a usable API key, from the org's own stored keys or the
  // host's environment variables.
  aiKeyProviders: AIProvider[];
  // Resolved dictation model, null when unavailable. Hides the mic button.
  sttModel: STTModel | null;
  seatsInUse: number;
  roles: Role[];
  teams?: Team[];
  error?: string;
  // The Enterprise SSO connection the user's orgs require when the current login doesn't use it
  requiredSSOConnectionId?: string;
  userSuspended: boolean;
  // The org requires MFA and the current session didn't use it
  mfaRequired?: boolean;
  mfaEnabled?: boolean;
  mfaRecoveryCodesRemaining?: number;
  // From the server, which knows the real login method
  mfaSession?: boolean;
  mfaManagedByIdp?: boolean;
  orgSuspended: boolean;
  hasCommercialFeature: (feature: CommercialFeature) => boolean;
  commercialFeatureLowestPlan?: Partial<Record<CommercialFeature, AccountPlan>>;
  permissionsUtil: Permissions;
  watching: {
    experiments: string[];
    features: string[];
  };
  canSubscribe: boolean;
  freeSeats: number;
  usage?: OrganizationUsage;
  sdkPayloadSizeAlerts: SdkPayloadSizeAlert[];
  expiringPersonalAccessTokens: GetOrganizationResponse["expiringPersonalAccessTokens"];
  expiringApiKeys: GetOrganizationResponse["expiringApiKeys"];
}

interface UserResponse {
  status: number;
  userId: string;
  userName: string;
  email: string;
  pylonHmacHash: string;
  verified: boolean;
  superAdmin: SuperAdmin;
  npsSurveyAt?: string;
  accountCreatedAt?: string;
  npsSurveyEnabled?: boolean;
  mfaEnabled?: boolean;
  mfaRecoveryCodesRemaining?: number;
  mfaSession?: boolean;
  mfaManagedByIdp?: boolean;
  organizations?: UserOrganizations;
  currentUserPermissions: UserPermissions;
}

export const UserContext = createContext<UserContextValue>({
  permissions: { ...DEFAULT_PERMISSIONS, check: () => false },
  settings: {},
  users: new Map(),
  roles: [],
  commercialFeatures: [],
  getUserDisplay: () => "",
  getOwnerDisplay: () => "",
  updateUser: async () => {
    // Do nothing
  },
  refreshOrganization: async () => {
    // Do nothing
  },
  organization: {},
  newAppShell: null,
  agreements: [],
  aiKeyProviders: [],
  sttModel: null,
  subscription: null,
  licenseError: "",
  seatsInUse: 0,
  teams: [],
  hasCommercialFeature: () => false,
  permissionsUtil: new Permissions({
    global: {
      permissions: {},
      limitAccessByEnvironment: false,
      environments: [],
    },
    projects: {},
  }),
  watching: {
    experiments: [],
    features: [],
  },
  canSubscribe: false,
  freeSeats: 3,
  sdkPayloadSizeAlerts: [],
  expiringPersonalAccessTokens: [],
  expiringApiKeys: [],
  userSuspended: false,
  orgSuspended: false,
});

export function useUser() {
  return useContext(UserContext);
}

let currentUser: null | {
  id: string;
  org: string;
  role: string;
  effectiveAccountPlan: string;
  orgCreationDate: string;
} = null;
export function getCurrentUser() {
  return currentUser;
}

function getRequiredSSOConnectionId(error: unknown) {
  if (!(error instanceof ApiCallError) || error.code !== "sso_required") {
    return undefined;
  }
  const parsed = z
    .object({ ssoConnectionId: z.string() })
    .safeParse(error.details);
  return parsed.success ? parsed.data.ssoConnectionId : undefined;
}

function isUserSuspendedError(error: unknown) {
  return error instanceof ApiCallError && error.code === "user_suspended";
}

function isMfaRequiredError(error: unknown) {
  return error instanceof ApiCallError && error.code === "mfa_required";
}

export function UserContextProvider({ children }: { children: ReactNode }) {
  const { apiCall, isAuthenticated, orgId, setOrganizations } = useAuth();

  const {
    data,
    mutate: mutateUser,
    error,
  } = useApi<UserResponse>(`/user`, {
    shouldRun: () => isAuthenticated,
    orgScoped: false,
    shouldRetryOnError: (e) => !isUserSuspendedError(e),
  });

  const updateUser = useCallback(async () => {
    await mutateUser();
  }, [mutateUser]);

  const router = useRouter();

  const {
    data: currentOrg,
    mutate: mutateOrganization,
    error: orgLoadingError,
  } = useApi<GetOrganizationResponse>(`/organization`, {
    shouldRun: () => !!orgId,
    shouldRetryOnError: (e) => !isMfaRequiredError(e),
  });

  // An expired auth proxy session (e.g. Google IAP) answers API calls in plain text; only a top-level navigation can re-authenticate it, so reload, at most once a minute
  const AUTH_PROXY_RELOAD_KEY = "gb-auth-proxy-reload";
  const proxyAuthError = [error, orgLoadingError].some(
    (e) =>
      e instanceof NonJsonResponseError &&
      (e.status === 401 || e.status === 403),
  );
  useEffect(() => {
    if (!proxyAuthError) return;
    try {
      const lastReload = parseInt(
        window.sessionStorage.getItem(AUTH_PROXY_RELOAD_KEY) || "0",
        10,
      );
      if (Date.now() - lastReload < 60_000) return;
      window.sessionStorage.setItem(AUTH_PROXY_RELOAD_KEY, `${Date.now()}`);
    } catch (e) {
      // no guard available; don't risk a reload loop
      return;
    }
    window.location.reload();
  }, [proxyAuthError]);

  const refreshOrganization = useCallback(
    async (options?: RefreshOrganizationOptions) => {
      if (!options?.forceLicenseRefresh) {
        await mutateOrganization();
        return;
      }

      const organization = await apiCall<GetOrganizationResponse>(
        "/organization?forceLicenseRefresh=true",
        { method: "GET" },
      );
      await mutateOrganization(organization, false);
    },
    [apiCall, mutateOrganization],
  );

  const hashedOrganizationId = useMemo(() => {
    const id = currentOrg?.organization?.id || "";
    if (!id) return "";
    return sha256(GROWTHBOOK_SECURE_ATTRIBUTE_SALT + id).toString();
  }, [currentOrg?.organization?.id]);

  useEffect(() => {
    if (data?.organizations && setOrganizations) {
      setOrganizations(
        data.organizations,
        hasSuperAdminPermission(data.superAdmin, "impersonate"),
      );
    }
  }, [data, setOrganizations]);

  const users = useMemo(() => {
    const userMap = new Map<string, ExpandedMember>();
    const members = currentOrg?.members;
    if (!members) return userMap;
    members.forEach((member) => {
      userMap.set(member.id, member);
    });
    return userMap;
  }, [currentOrg?.members]);

  const teams = useMemo(() => {
    return currentOrg?.teams.map((team) => {
      const hydratedMembers = team.members?.reduce<ExpandedMember[]>(
        (res, member) => {
          const user = users.get(member);
          if (user) {
            res.push(user);
          }
          return res;
        },
        [],
      );
      return { ...team, members: hydratedMembers };
    });
  }, [currentOrg?.teams, users]);

  let user = users.get(data?.userId || "");
  if (!user && data) {
    user = {
      email: data.email,
      verified: data.verified,
      id: data.userId,
      environments: [],
      limitAccessByEnvironment: false,
      name: data.userName,
      role: hasSuperAdminPermission(data.superAdmin, "impersonate")
        ? getSuperadminDefaultRole()
        : "readonly",
      projectRoles: [],
    };
  }

  // Update current user data for telemetry data
  useEffect(() => {
    currentUser = {
      org: orgId || "",
      id: data?.userId || "",
      role: user?.role || "",
      effectiveAccountPlan: currentOrg?.effectiveAccountPlan ?? "",
      orgCreationDate: currentOrg?.organization?.dateCreated
        ? getValidDate(currentOrg.organization.dateCreated).toISOString()
        : "",
    };
  }, [
    orgId,
    currentOrg?.effectiveAccountPlan,
    currentOrg?.organization,
    data?.userId,
    user?.role,
  ]);

  // User/build GrowthBook attributes
  useEffect(() => {
    let anonymous_id = "";
    // This is an undocumented way to get the anonymous id from Jitsu
    // Lots of type guards added to avoid breaking if we update Jitsu in the future
    const jitsu = getJitsuClient();
    if (
      jitsu &&
      "getAnonymousId" in jitsu &&
      typeof jitsu.getAnonymousId === "function"
    ) {
      const _anonymous_id = jitsu.getAnonymousId();
      if (typeof _anonymous_id === "string") {
        anonymous_id = _anonymous_id;
      }
    }

    const build = getGrowthBookBuild();

    growthbook.updateAttributes({
      anonymous_id,
      id: data?.userId || "",
      user_id: data?.userId || "",
      superAdmin: hasSuperAdminPermission(data?.superAdmin, "view"),
      cloud: isCloud(),
      // Raw _ga value, matching Jitsu's ids.ga; cloud-only since self-hosted it's the customer's GA
      gaCookie: isCloud() ? Cookies.get("_ga") || "" : "",
      multiOrg: isMultiOrg(),
      configFile: hasFileConfig(),
      usingSSO: usingSSO(),
      buildSHA: build.sha,
      buildDate: build.date,
      buildVersion: build.lastVersion,
      userDateCreated: data?.accountCreatedAt
        ? getValidDate(data.accountCreatedAt).toISOString()
        : "",
      orgOwnerJobTitle:
        currentOrg?.organization?.demographicData?.ownerJobTitle,
      orgOwnerUsageIntents:
        currentOrg?.organization?.demographicData?.ownerUsageIntents,
    });
  }, [
    data?.superAdmin,
    data?.userId,
    data?.accountCreatedAt,
    currentOrg?.organization?.demographicData?.ownerJobTitle,
    currentOrg?.organization?.demographicData?.ownerUsageIntents,
  ]);

  // Org GrowthBook attributes
  useEffect(() => {
    growthbook.updateAttributes({
      role: user?.role || "",
      organizationId: hashedOrganizationId,
      cloudOrgId: isCloud() ? currentOrg?.organization?.id || "" : "",
      orgDateCreated: currentOrg?.organization?.dateCreated
        ? getValidDate(currentOrg.organization.dateCreated).toISOString()
        : "",
      // null until the plan loads, which the tracking plugin's eventFilter checks
      accountPlan: currentOrg?.effectiveAccountPlan || null,
      hasLicenseKey: !!currentOrg?.organization?.licenseKey,
      freeSeats: currentOrg?.organization?.freeSeats || 3,
      discountCode: currentOrg?.organization?.discountCode || "",
      isVercelIntegration: !!currentOrg?.organization?.isVercelIntegration,
    });
  }, [currentOrg, hashedOrganizationId, user?.role]);

  // Page GrowthBook attributes
  useEffect(() => {
    growthbook.setURL(window.location.href);
    growthbook.updateAttributes({
      url: router?.pathname || "",
      page_id: getOrGeneratePageId(),
    });
  }, [router?.pathname]);

  // Track logged-in page views
  useEffect(() => {
    if (!currentOrg?.organization?.id) return;
    trackPageView(router.pathname);
  }, [router?.pathname, currentOrg?.organization?.id]);

  useEffect(() => {
    if (!data?.email) return;

    // Error tracking only enabled on GrowthBook Cloud
    if (isSentryEnabled()) {
      sentrySetUser({ email: data.email, id: data.userId });
    }
  }, [data?.email, data?.userId]);

  useEffect(() => {
    // Error tracking only enabled on GrowthBook Cloud
    const orgId = currentOrg?.organization?.id;
    if (isSentryEnabled() && orgId) {
      sentrySetTag("organization", orgId);
    }
  }, [currentOrg?.organization?.id]);

  const hasVisualEditorPromo = useFeatureIsOn("visual-editor-free-access");

  const commercialFeatures = useMemo(() => {
    const features = new Set<CommercialFeature>(
      currentOrg?.commercialFeatures || [],
    );
    // This is a temporary override to give some users access to the visual editor
    // If we decide to keep this, we should add a getEffectiveCommercialFeatures that expands this functionality
    if (hasVisualEditorPromo) features.add("visual-editor");
    return features;
  }, [currentOrg?.commercialFeatures, hasVisualEditorPromo]);

  const permissionsCheck = useCallback(
    (
      permission: Permission,
      project?: string[] | string,
      envs?: string[],
    ): boolean => {
      if (!currentOrg?.currentUserPermissions || !currentOrg || !data?.userId)
        return false;

      return userHasPermission(
        currentOrg.currentUserPermissions,
        permission,
        project,
        envs ? [...envs] : undefined,
      );
    },
    [currentOrg, data?.userId],
  );

  const permissions = useMemo(() => {
    // Build out permissions object for backwards-compatible `permissions.manageTeams` style usage
    const permissions: Record<GlobalPermission, boolean> = {
      ...DEFAULT_PERMISSIONS,
    };

    for (const permission in permissions) {
      permissions[permission] =
        currentOrg?.currentUserPermissions?.global.permissions[permission] ||
        false;
    }

    return {
      ...permissions,
      check: permissionsCheck,
    };
  }, [
    currentOrg?.currentUserPermissions?.global.permissions,
    permissionsCheck,
  ]);

  const permissionsUtil = useMemo(() => {
    const basePermissions: UserPermissions =
      currentOrg?.currentUserPermissions || {
        global: {
          permissions: {},
          limitAccessByEnvironment: false,
          environments: [],
        },
        projects: {},
      };

    return new Permissions(basePermissions);
  }, [currentOrg?.currentUserPermissions]);

  const getUserDisplay = useCallback(
    (id: string, fallback = true) => {
      const u = users.get(id);
      if (!u && fallback) return id;
      return u?.name || u?.email || "";
    },
    [users],
  );

  const getOwnerDisplay = useCallback(
    (owner: string | undefined) => {
      return getOwnerDisplayName({ owner, users });
    },
    [users],
  );

  const watching = useMemo(() => {
    return {
      experiments: currentOrg?.watching?.experiments || [],
      features: currentOrg?.watching?.features || [],
    };
  }, [currentOrg]);

  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (data) setReady(true);
  }, [data]);

  const organization: Partial<OrganizationInterface> | undefined =
    currentOrg?.organization;
  const subscription = currentOrg?.subscription || null;
  const license = currentOrg?.license;

  const canSubscribe = useMemo(() => {
    const disableSelfServeBilling =
      organization?.disableSelfServeBilling || false;

    if (disableSelfServeBilling) return false;

    if (organization?.enterprise) return false; //TODO: Remove this once we have moved the license off the organization

    if (license?.plan === "enterprise") return false;

    // if already on pro, they must have a subscription - some self-hosted pro have an annual contract not directly through stripe.
    if (
      license &&
      ["pro", "pro_sso"].includes(license.plan || "") &&
      !subscription?.externalId
    )
      return false;

    if (["active", "trialing", "past_due"].includes(subscription?.status || ""))
      return false;

    return true;
  }, [organization, license, subscription]);

  return (
    <UserContext.Provider
      value={{
        ready: ready,
        userId: data?.userId,
        name: data?.userName,
        email: data?.email,
        pylonHmacHash: data?.pylonHmacHash,
        superAdmin: data?.superAdmin,
        npsSurveyAt: data?.npsSurveyAt,
        accountCreatedAt: data?.accountCreatedAt,
        npsSurveyEnabled: data?.npsSurveyEnabled,
        updateUser,
        user,
        users,
        getUserDisplay: getUserDisplay,
        getOwnerDisplay: getOwnerDisplay,
        refreshOrganization,
        roles: currentOrg?.roles || [],
        permissions,
        permissionsUtil,
        settings: currentOrg?.organization?.settings || {},
        license,
        installationName: currentOrg?.installationName || undefined,
        subscription,
        enterpriseSSO: currentOrg?.enterpriseSSO || undefined,
        accountPlan: currentOrg?.accountPlan,
        effectiveAccountPlan: currentOrg?.effectiveAccountPlan,
        commercialFeatureLowestPlan: currentOrg?.commercialFeatureLowestPlan,
        licenseError: currentOrg?.licenseError || "",
        commercialFeatures: [...commercialFeatures],
        agreements: currentOrg?.agreements || [],
        aiKeyProviders: currentOrg?.aiKeyProviders || [],
        sttModel: currentOrg?.sttModel || null,
        organization: organization || {},
        newAppShell: currentOrg ? !!currentOrg.newAppShell : null,
        seatsInUse: currentOrg?.seatsInUse || 0,
        teams,
        error: error?.message || orgLoadingError?.message,
        requiredSSOConnectionId: getRequiredSSOConnectionId(error),
        userSuspended: isUserSuspendedError(error),
        mfaRequired: isMfaRequiredError(orgLoadingError),
        mfaEnabled: data?.mfaEnabled,
        mfaRecoveryCodesRemaining: data?.mfaRecoveryCodesRemaining,
        mfaSession: data?.mfaSession,
        mfaManagedByIdp: data?.mfaManagedByIdp,
        orgSuspended:
          organization?.suspended === true &&
          !hasSuperAdminPermission(data?.superAdmin, "impersonate"),
        hasCommercialFeature: (feature) => commercialFeatures.has(feature),
        watching: watching,
        canSubscribe,
        freeSeats: organization?.freeSeats || 3,
        usage: currentOrg?.usage,
        sdkPayloadSizeAlerts: currentOrg?.sdkPayloadSizeAlerts ?? [],
        expiringPersonalAccessTokens:
          currentOrg?.expiringPersonalAccessTokens ?? [],
        expiringApiKeys: currentOrg?.expiringApiKeys ?? [],
      }}
    >
      {children}
    </UserContext.Provider>
  );
}
