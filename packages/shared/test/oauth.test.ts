import type { OrganizationSettings } from "shared/types/organization";
import { getOAuthAccessPolicy, isOAuthClientAllowed } from "../src/util/oauth";
import { oauthAppPropsValidator } from "../src/validators/oauth";

describe("getOAuthAccessPolicy", () => {
  it("defaults to allowing any client", () => {
    expect(getOAuthAccessPolicy(undefined)).toBe("any");
    expect(getOAuthAccessPolicy({})).toBe("any");
  });

  it("keeps blocking OAuth for orgs that disabled PATs before the setting existed", () => {
    expect(getOAuthAccessPolicy({ disablePersonalAccessTokens: true })).toBe(
      "none",
    );
  });

  it("lets an explicit policy override the PAT kill switch", () => {
    expect(
      getOAuthAccessPolicy({
        disablePersonalAccessTokens: true,
        oauthAccess: "org-apps",
      }),
    ).toBe("org-apps");
    expect(
      getOAuthAccessPolicy({
        disablePersonalAccessTokens: true,
        oauthAccess: "any",
      }),
    ).toBe("any");
  });

  it.each(["org_apps", "None", false])(
    "treats an unrecognized config.yml value (%p) as none",
    (oauthAccess) => {
      const settings = { oauthAccess } as unknown as OrganizationSettings;
      expect(getOAuthAccessPolicy(settings)).toBe("none");
      expect(isOAuthClientAllowed({ id: "org-1", settings }, null)).toBe(false);
    },
  );
});

describe("isOAuthClientAllowed", () => {
  it.each([
    ["any", true, true, true],
    ["org-apps", true, false, false],
    ["none", false, false, false],
  ] as const)(
    "under %s allows own org app=%s, another org's app=%s, DCR client=%s",
    (oauthAccess, ownApp, otherOrgApp, dcrClient) => {
      const org = { id: "org-1", settings: { oauthAccess } };
      expect(isOAuthClientAllowed(org, "org-1")).toBe(ownApp);
      expect(isOAuthClientAllowed(org, "org-2")).toBe(otherOrgApp);
      expect(isOAuthClientAllowed(org, null)).toBe(dcrClient);
    },
  );
});

describe("oauthAppPropsValidator", () => {
  it("rejects a redirect URI without a scheme instead of throwing", () => {
    const result = oauthAppPropsValidator.safeParse({
      clientName: "Internal MCP",
      redirectUris: ["mcp.example.com/callback"],
    });
    expect(result.success).toBe(false);
  });
});
