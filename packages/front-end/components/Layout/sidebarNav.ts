import { GrowthBook } from "@growthbook/growthbook-react";
import { GlobalPermission } from "shared/types/organization";
import { Permissions, hasSuperAdminPermission } from "shared/permissions";
import { SuperAdmin } from "shared/validators";
import { SegmentInterface } from "shared/types/segment";
import { isCloud, isMultiOrg } from "@/services/env";
import { isInterleavingEnabled } from "@/services/interleaving";
import { PermissionFunctions } from "@/services/UserContext";

export type SidebarLinkFilterProps = {
  permissionsUtils: Permissions;
  segments: SegmentInterface[];
  permissions: Record<GlobalPermission, boolean> & PermissionFunctions;
  superAdmin: boolean;
  isCloud: boolean;
  isMultiOrg: boolean;
  gb?: GrowthBook;
  project?: string;
};

export type SidebarLinkProps = {
  name: string;
  href: string;
  path: RegExp;
  filter?: (props: SidebarLinkFilterProps) => boolean;
  subLinks?: SidebarLinkProps[];
  beta?: boolean;
};

/**
 * Same inputs the sidebar uses for `filter` on nav links: use it for Cmd+K and
 * tests so visibility stays in sync.
 */
export function buildSidebarLinkFilterProps(input: {
  permissionsUtils: Permissions;
  permissions: Record<GlobalPermission, boolean> & PermissionFunctions;
  superAdmin: SuperAdmin | undefined;
  gb: GrowthBook | undefined;
  project: string | undefined;
  segments: SegmentInterface[];
}): SidebarLinkFilterProps {
  return {
    permissionsUtils: input.permissionsUtils,
    permissions: input.permissions,
    // Any super admin permission includes the admin page
    superAdmin: hasSuperAdminPermission(input.superAdmin, "view"),
    isCloud: isCloud(),
    isMultiOrg: isMultiOrg(),
    gb: input.gb,
    project: input.project,
    segments: input.segments,
  };
}

/**
 * A stable id per top-level group, so the sidebar places each one by id and a
 * new group can't be left out (Sidebar.tsx's GROUP_ICONS).
 */
export type NavGroupId =
  | "home"
  | "features"
  | "experimentation"
  | "productAnalytics"
  | "metricsAndData"
  | "insights"
  | "sdkConfiguration"
  | "settings"
  | "admin";
type NavGroup = SidebarLinkProps & { id: NavGroupId };

export const navlinks: NavGroup[] = [
  {
    id: "home",
    name: "Home",
    href: "/",
    path: /^$/,
  },
  {
    id: "features",
    name: "Features",
    href: "/features",
    path: /^(features|constants|configs)/,
    // Clicking the parent navigates to Feature Flags and expands, so the first
    // sub-link is pre-selected.
    subLinks: [
      {
        name: "Feature Flags",
        href: "/features",
        path: /^features/,
      },
      {
        name: "Configs",
        href: "/configs",
        path: /^configs/,
        beta: true,
      },
      {
        name: "Constants",
        href: "/constants",
        path: /^constants/,
      },
    ],
  },
  {
    id: "experimentation",
    name: "Experimentation",
    href: "/experiments",
    path: /^(experiments|experiment\/|bandit|contextual-bandit|holdout|namespaces|power-calculator)/,
    subLinks: [
      {
        name: "Experiments",
        href: "/experiments",
        path: /^(experiments(\/(?!template|explore)|$)|experiment\/)/,
      },
      {
        name: "Bandits",
        href: "/bandits",
        path: /^bandits?($|\/)/,
      },
      {
        name: "Contextual Bandits",
        href: "/contextual-bandits",
        path: /^contextual-bandits?($|\/)/,
        // Default ON; the remote flag only turns this off for specific orgs.
        filter: ({ gb }) =>
          gb?.getFeatureValue("contextual-bandits", true) ?? true,
      },
      {
        name: "Interleaving",
        href: "/interleavings",
        path: /^interleavings?($|\/)/,
        filter: ({ gb }) => isInterleavingEnabled(gb),
        beta: true,
      },
      {
        name: "Holdouts",
        href: "/holdouts",
        // The list and a holdout's page (holdout/[hid]).
        path: /^holdouts?($|\/)/,
      },
      {
        name: "Templates",
        href: "/experiments/templates",
        // The list and a template's page (experiments/template/[tid]).
        path: /^experiments\/templates?($|\/)/,
      },
      {
        name: "Power Calculator",
        href: "/power-calculator",
        path: /^power-calculator/,
      },
      {
        name: "Namespaces",
        href: "/namespaces",
        path: /^namespaces/,
      },
      // {
      //   name: "Search",
      //   href: "/experiments/explore",
      //   path: /^experiments\/explore/,
      // },
    ],
  },
  {
    id: "productAnalytics",
    name: "Product Analytics",
    href: "/product-analytics/explore",
    path: /^(product-analytics|sql-explorer|session-replay)/,
    subLinks: [
      {
        name: "Explore",
        href: "/product-analytics/explore",
        path: /^product-analytics\/explore(\/(?!funnel|journey|sql).*)?$/,
      },
      {
        name: "Funnels",
        href: "/product-analytics/explore/funnel",
        path: /^product-analytics\/explore\/funnel/,
      },
      {
        name: "User Journeys",
        href: "/product-analytics/explore/journey",
        path: /^product-analytics\/explore\/journey/,
        beta: true,
      },
      {
        name: "SQL Explorer",
        href: "/product-analytics/explore/sql",
        path: /^product-analytics\/explore\/sql/,
      },
      {
        name: "Dashboards",
        href: "/product-analytics/dashboards",
        path: /^product-analytics\/dashboards/,
      },
      {
        name: "Session Replay",
        href: "/session-replay",
        path: /^session-replay/,
        beta: true,
        filter: ({ gb, permissionsUtils }) =>
          !!gb?.isOn("session-replays") &&
          permissionsUtils.canViewSomeSessionReplays(),
      },
    ],
  },
  {
    id: "metricsAndData",
    name: "Metrics and Data",
    href: "/metrics",
    path: /^(metric\/|metrics|segment|dimension|datasources|fact-|metric-group|populations)/,
    subLinks: [
      {
        name: "Metrics",
        href: "/metrics",
        path: /^(metric\/|metrics|fact-metric|metric-group)/,
      },
      {
        name: "Fact Tables",
        href: "/fact-tables",
        path: /^fact-tables/,
      },
      {
        name: "Populations",
        href: "/populations",
        path: /^populations/,
        filter: ({ gb }) => !!gb?.isOn("populations"),
      },
      {
        name: "Segments",
        href: "/segments",
        path: /^segment/,
        filter: ({ segments }) => segments.length > 0,
      },
      {
        name: "Dimensions",
        href: "/dimensions",
        path: /^dimension/,
      },
      {
        name: "Data Sources",
        href: "/datasources",
        path: /^datasources/,
      },
    ],
  },
  {
    id: "insights",
    name: "Insights",
    href: "/insights/health",
    path: /^(dashboard|insights|learnings|timeline|metric-effect|correlations|presentation)/,
    subLinks: [
      {
        name: "Health",
        href: "/insights/health",
        path: /^insights\/health/,
      },
      {
        name: "Impact",
        href: "/insights/impact",
        path: /^insights\/impact/,
      },
      {
        name: "Learnings",
        href: "/learnings",
        path: /^learnings/,
      },
      {
        name: "Timeline",
        href: "/timeline",
        path: /^(timeline)/,
      },
      // {
      //   name: "Interaction Effects",
      //   href: "/interactions",
      //   path: /^(interaction)/,
      // },
      {
        name: "Metric Effects",
        href: "/metric-effects",
        path: /^(metric-effect)/,
      },
      {
        name: "Metric Correlations",
        href: "/correlations",
        path: /^(correlations)/,
      },
      {
        name: "Presentations",
        href: "/presentations",
        path: /^presentation/,
      },
    ],
  },
  {
    id: "sdkConfiguration",
    name: "SDK Configuration",
    href: "/sdks",
    path: /^(attributes|environments|saved-groups|sdks|archetypes)/,
    subLinks: [
      {
        name: "SDK Connections",
        href: "/sdks",
        path: /^sdks/,
      },
      {
        name: "Attributes",
        href: "/attributes",
        path: /^attributes/,
      },
      {
        name: "Environments",
        href: "/environments",
        path: /^environments/,
      },
      {
        name: "Saved Groups",
        href: "/saved-groups",
        path: /^saved-groups/,
      },
      {
        name: "Archetypes",
        href: "/archetypes",
        path: /^archetypes/,
      },
      {
        name: "Exposures Debugger",
        href: "/exposure-debugger",
        path: /^exposure-debugger/,
      },
    ],
  },
  {
    id: "settings",
    name: "Settings",
    href: "/settings",
    path: /^(settings|projects?|integrations|events|importing)/,
    subLinks: [
      {
        name: "General",
        href: "/settings",
        path: /^settings$/,
        filter: ({ permissionsUtils }) =>
          permissionsUtils.canManageOrgSettings(),
      },
      {
        name: "Projects",
        href: "/projects",
        path: /^project/,
        filter: ({ permissionsUtils }) =>
          permissionsUtils.canViewProjectsPage(),
      },
      {
        name: "Members",
        href: "/settings/team",
        path: /^settings\/team/,
        filter: ({ permissionsUtils }) => permissionsUtils.canManageTeam(),
      },
      {
        name: "Tags",
        href: "/settings/tags",
        path: /^settings\/tags/,
        filter: ({ permissionsUtils }) =>
          permissionsUtils.canCreateAndUpdateTag() ||
          permissionsUtils.canDeleteTag(),
      },
      {
        name: "Experiment Quality",
        href: "/settings/experiment-quality",
        path: /^settings\/experiment-quality/,
        // Project admins customize their own Projects
        filter: ({ permissionsUtils }) =>
          permissionsUtils.canManageOrgSettings() ||
          permissionsUtils.canManageSomeProjects(),
      },
      {
        name: "Custom Fields",
        href: "/settings/customfields",
        path: /^settings\/customfields/,
      },
      {
        name: "API Keys",
        href: "/settings/keys",
        path: /^settings\/keys/,
        filter: ({ permissionsUtils }) => permissionsUtils.canViewApiKeys(),
      },
      {
        name: "Manage PATs",
        href: "/settings/personal-access-tokens",
        path: /^settings\/personal-access-tokens/,
        filter: ({ permissionsUtils }) =>
          permissionsUtils.canManageOrgSettings() ||
          permissionsUtils.canManagePersonalAccessTokens(),
      },
      {
        name: "Webhooks",
        href: "/settings/webhooks",
        path: /^settings\/webhooks/,
        filter: ({ permissionsUtils }) =>
          permissionsUtils.canManageSomeEventWebhooks(),
      },
      {
        name: "Events Log",
        href: "/events",
        path: /^events/,
        filter: ({ permissionsUtils }) => permissionsUtils.canViewAuditLogs(),
      },
      {
        name: "Slack",
        href: "/integrations/slack",
        path: /^integrations\/slack/,
        filter: ({ permissionsUtils }) =>
          permissionsUtils.canManageIntegrations(),
      },
      {
        // The importer lives in General; this reaches it for roles that can't see General.
        name: "Import Your Data",
        href: "/importing",
        path: /^importing/,
        filter: ({ permissionsUtils }) =>
          !permissionsUtils.canManageOrgSettings() &&
          permissionsUtils.canViewFeatureModal() &&
          permissionsUtils.canCreateEnvironment({
            projects: [],
            id: "",
          }) &&
          permissionsUtils.canCreateProjects(),
      },
      {
        name: "Usage",
        href: "/settings/usage",
        path: /^settings\/usage/,
        filter: ({ permissionsUtils, isCloud }) =>
          permissionsUtils.canViewUsage() && isCloud,
      },
      {
        name: "Custom Hooks",
        href: "/settings/custom-hooks",
        path: /^settings\/custom-hooks/,
        filter: ({ permissionsUtils, isCloud }) =>
          !isCloud && permissionsUtils.canCreateCustomHook({ projects: [] }),
      },
      {
        name: "Billing",
        href: "/settings/billing",
        path: /^settings\/billing/,
        filter: ({ permissionsUtils }) => permissionsUtils.canManageBilling(),
      },
    ],
  },
  {
    id: "admin",
    name: "Admin",
    href: "/admin",
    path: /^admin/,
    filter: ({ superAdmin, isMultiOrg }) => superAdmin && isMultiOrg,
  },
];

export const settingsNavLink = navlinks.find((l) => l.name === "Settings")!;

export function isSettingsRoute(route: string): boolean {
  return settingsNavLink.path.test(route.replace(/^\//, ""));
}

export type FlatNavItem = {
  name: string;
  href: string;
  /** Top-level section label when this row is a child link */
  parentName?: string;
};

/**
 * Linear list of sidebar destinations for search (e.g. Cmd+K), using the same
 * filter rules as the sidebar: parent hidden if its filter fails; if it
 * has subLinks, hidden when no child passes filter (same as empty permittedSubLinks).
 *
 * Parent section rows (e.g. "Experimentation", "SDK Configuration") are omitted;
 * only standalone top-level links and permitted children are included.
 */
export function flattenNavItems(
  links: SidebarLinkProps[],
  filterProps: SidebarLinkFilterProps,
): FlatNavItem[] {
  const out: FlatNavItem[] = [];

  for (const link of links) {
    if (link.filter && !link.filter(filterProps)) {
      continue;
    }

    const subLinks = link.subLinks ?? [];
    const permitted = subLinks.filter(
      (l) => !l.filter || l.filter(filterProps),
    );

    if (subLinks.length > 0 && permitted.length === 0) {
      continue;
    }

    if (subLinks.length === 0) {
      out.push({ name: link.name, href: link.href });
    } else {
      for (const child of permitted) {
        out.push({
          name: child.name,
          href: child.href,
          parentName: link.name,
        });
      }
    }
  }

  return out;
}
