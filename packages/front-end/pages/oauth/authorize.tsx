import { useRouter } from "next/router";
import { ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { Box, Flex, Separator } from "@radix-ui/themes";
import { PiArrowCounterClockwise, PiLock, PiUserCircle } from "react-icons/pi";
import { LOOPBACK_HOSTS } from "shared/validators";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import { DefinitionsProvider } from "@/services/DefinitionsContext";
import useApi from "@/hooks/useApi";
import { allowSelfOrgCreation } from "@/services/env";
import LoadingOverlay from "@/components/LoadingOverlay";
import UserAvatar from "@/components/Avatar/UserAvatar";
import PermissionsField, {
  useAllowedPermissions,
} from "@/components/Settings/PermissionsField";
import {
  initialPermissions,
  isComplete,
  PermissionsValue,
  rulesProblem,
  tokenFields,
} from "@/components/Settings/apiKeyPermissions";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import { Select, SelectItem } from "@/ui/Select";
import TextField from "@/ui/TextField";
import Text from "@/ui/Text";

type AuthorizeInfoResponse = {
  status: number;
  message?: string;
  client?: { clientId: string; clientName: string };
  redirectUri?: string;
  organizations?: { id: string; name: string }[];
  user?: { id: string; email: string; name: string };
};

// Where the authorization code will be delivered. This is the one signal on
// this page the app cannot fake: the code always goes to a redirect_uri
// pre-registered by the client.
//
// Loopback targets hand the code to something already running on this
// machine, so a bare "localhost:8787" is noise and is not shown. Every other
// target is shown in full, custom schemes included: the scheme alone doesn't
// say which app or site receives the code.
function getRedirectDestination(redirectUri?: string): string | null {
  if (!redirectUri) return null;
  try {
    const url = new URL(redirectUri);
    const isLoopback =
      (url.protocol === "http:" || url.protocol === "https:") &&
      LOOPBACK_HOSTS.includes(url.hostname);
    if (isLoopback) return null;
    // Show the parsed form: no `user@` prefix to fake a host, and IDN hosts in punycode.
    url.username = "";
    url.password = "";
    return url.href;
  } catch {
    return null;
  }
}

// Shared narrow-page wrapper so the consent and success screens can't drift.
function ConsentPageWrapper({ children }: { children: ReactNode }) {
  return (
    <Box maxWidth="520px" mx="auto" my="5" px="4">
      {children}
    </Box>
  );
}

// Icon box is pinned to the text's line-height so the glyph centers on the
// first line rather than floating above it (the same trick Callout uses).
function AccessItem({
  icon,
  children,
}: {
  icon: ReactNode;
  children: ReactNode;
}) {
  return (
    <Flex gap="3" align="start">
      <Flex
        align="center"
        justify="center"
        flexShrink="0"
        height="var(--line-height-2)"
        style={{ color: "var(--violet-11)" }}
      >
        {icon}
      </Flex>
      <Text size="md" color="text-mid">
        {children}
      </Text>
    </Flex>
  );
}

/**
 * OAuth consent page. MCP (and future CLI) clients redirect here with
 * client_id, redirect_uri, code_challenge, state, etc. The user must already
 * be logged in (normal AuthProvider flow); they pick an organization and
 * approve, then we mint an auth code and redirect back to the client.
 */
/**
 * A user who just signed up has no organization, and approving requires one. Offer
 * to create it here rather than dead-ending the flow they were sent into.
 *
 * Where self-serve creation is off (single-org self-hosted), say what to do instead
 * — an admin has to invite them, and no amount of retrying will change that.
 */
function NoOrganization({ onCreated }: { onCreated: () => void }) {
  const { apiCall } = useAuth();
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const create = async () => {
    setError(null);
    setCreating(true);
    try {
      await apiCall("/organization", {
        method: "POST",
        body: JSON.stringify({ company: name.trim() }),
      });
      onCreated();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not create the organization.",
      );
    } finally {
      setCreating(false);
    }
  };

  if (!allowSelfOrgCreation()) {
    return (
      <Callout status="warning">
        You are not a member of any organization yet. Ask an admin to invite
        you, then come back to this page.
      </Callout>
    );
  }

  return (
    <Box>
      <Callout status="info" mb="3">
        You are not a member of any organization yet. Create one to continue.
      </Callout>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          create();
        }}
      >
        <TextField
          label="Organization name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Acme Inc."
          error={error ?? undefined}
        />
        <Button
          type="submit"
          mt="3"
          disabled={name.trim().length < 3}
          loading={creating}
        >
          Create organization
        </Button>
      </form>
    </Box>
  );
}

export default function OAuthAuthorizePage() {
  const router = useRouter();
  const {
    apiCall,
    isAuthenticated,
    loading: authLoading,
    orgId: activeOrgId,
    setOrgId: setActiveOrgId,
  } = useAuth();
  const { organization } = useUser();
  const allowed = useAllowedPermissions();

  const query = useMemo(() => {
    const q = router.query;
    return {
      client_id: typeof q.client_id === "string" ? q.client_id : "",
      redirect_uri: typeof q.redirect_uri === "string" ? q.redirect_uri : "",
      response_type: typeof q.response_type === "string" ? q.response_type : "",
      code_challenge:
        typeof q.code_challenge === "string" ? q.code_challenge : "",
      code_challenge_method:
        typeof q.code_challenge_method === "string"
          ? q.code_challenge_method
          : "S256",
      state: typeof q.state === "string" ? q.state : "",
      scope: typeof q.scope === "string" ? q.scope : "",
      resource: typeof q.resource === "string" ? q.resource : "",
    };
  }, [router.query]);

  // The default waits on the organization's plan, so it's derived until changed.
  const [changedPermissions, setPermissions] =
    useState<PermissionsValue | null>(null);
  const permissions =
    changedPermissions ?? initialPermissions(undefined, "pat", allowed);
  const [actionError, setActionError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [ssoLogoutUrl, setSsoLogoutUrl] = useState("");
  const [completedRedirectTo, setCompletedRedirectTo] = useState<string | null>(
    null,
  );

  const hasRequiredParams = !!query.client_id && !!query.redirect_uri;

  /**
   * Sign out without leaving the authorization request behind.
   *
   * Deliberately not the auth context's `logout()`: that redirects to the app origin,
   * which discards these query params and with them the whole request — the CLI would
   * sit polling for a code that is never coming. Ending the session and reloading in
   * place keeps the URL, so the sign-in screen renders over this page and the consent
   * screen returns for whoever signs in next.
   */
  const switchAccount = useCallback(async () => {
    setSwitching(true);
    setActionError("");
    try {
      const res = await apiCall<{ redirectURI?: string }>("/auth/logout", {
        method: "POST",
        credentials: "include",
      });
      if (res?.redirectURI) {
        // SSO with a logout endpoint. The identity provider holds its own session, so
        // skipping this would sign them straight back in as the same person and make
        // "use a different account" a lie. That round trip cannot carry these params,
        // so hand over the link with an explanation instead of silently losing them.
        setSsoLogoutUrl(res.redirectURI);
        setSwitching(false);
        return;
      }
      window.location.reload();
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : "Couldn't sign out. Try again.",
      );
      setSwitching(false);
    }
  }, [apiCall]);

  const infoQueryString = new URLSearchParams({
    client_id: query.client_id,
    redirect_uri: query.redirect_uri,
  }).toString();
  const {
    data: info,
    error: infoFetchError,
    isLoading: loadingInfo,
    mutate: mutateInfo,
  } = useApi<AuthorizeInfoResponse>(
    `/oauth/authorize/info?${infoQueryString}`,
    {
      // This page is `noOrganization` — the user picks the org here.
      orgScoped: false,
      autoRevalidate: false,
      shouldRun: () =>
        router.isReady && !authLoading && isAuthenticated && hasRequiredParams,
    },
  );

  // The organization the caller asked for (the setup wizard passes the one the
  // user was looking at), otherwise the only one there is. The choice lives in
  // the URL because choosing switches the app to that organization, so its
  // roles, Projects and plan load for the permissions, and that remounts this page.
  const wantedOrg =
    typeof router.query.org === "string" ? router.query.org : "";
  const userOrgs = info?.organizations ?? [];
  const orgId = userOrgs.some((o) => o.id === wantedOrg)
    ? wantedOrg
    : userOrgs.length === 1
      ? userOrgs[0].id
      : "";
  const chooseOrg = (id: string) =>
    router.replace({ query: { ...router.query, org: id } }, undefined, {
      shallow: true,
    });
  useEffect(() => {
    if (orgId && orgId !== activeOrgId) setActiveOrgId?.(orgId);
  }, [orgId, activeOrgId, setActiveOrgId]);
  const orgLoaded = !!orgId && organization?.id === orgId;

  const missingParamsError =
    router.isReady && !hasRequiredParams
      ? "Missing required parameters: client_id and redirect_uri"
      : "";
  const infoError =
    infoFetchError?.message ||
    (info && (info.status !== 200 || !info.client)
      ? info.message || "Failed to load authorization request"
      : "");
  // A failed Authorize leaves the form up so it can be corrected and retried.
  const fatalError = missingParamsError || infoError;
  const error = actionError || fatalError;
  // Never redirect to a redirect_uri the server hasn't matched to the client (RFC 6749 §4.1.2.1).
  const verifiedRedirectUri =
    !infoFetchError && info?.status === 200 && info.client
      ? info.redirectUri
      : undefined;

  const deny = useCallback(() => {
    if (!verifiedRedirectUri) return;
    const url = new URL(verifiedRedirectUri);
    url.searchParams.set("error", "access_denied");
    url.searchParams.set(
      "error_description",
      "The user denied the authorization request",
    );
    if (query.state) url.searchParams.set("state", query.state);
    window.location.assign(url.toString());
  }, [verifiedRedirectUri, query.state]);

  const approve = useCallback(async () => {
    if (!orgId) {
      setActionError("Please select an organization");
      return;
    }
    const problem = rulesProblem(permissions);
    if (problem) {
      setActionError(problem);
      return;
    }
    setSubmitting(true);
    setActionError("");
    try {
      const res = await apiCall<{
        status: number;
        redirectTo?: string;
        message?: string;
      }>("/oauth/authorize", {
        method: "POST",
        body: JSON.stringify({
          client_id: query.client_id,
          redirect_uri: query.redirect_uri,
          code_challenge: query.code_challenge,
          code_challenge_method: query.code_challenge_method,
          state: query.state || undefined,
          scope: query.scope || undefined,
          resource: query.resource || undefined,
          organization: orgId,
          permissions: tokenFields(permissions),
        }),
      });
      if (res.status !== 200 || !res.redirectTo) {
        setActionError(res.message || "Authorization failed");
        setSubmitting(false);
        return;
      }
      // Custom-scheme redirects (cursor://, etc.) often leave this tab open.
      // Show success immediately, then attempt the redirect.
      setCompletedRedirectTo(res.redirectTo);
      setSubmitting(false);
      window.location.assign(res.redirectTo);
    } catch (e) {
      setActionError(e instanceof Error ? e.message : String(e));
      setSubmitting(false);
    }
  }, [apiCall, orgId, permissions, query]);

  // Unauthenticated users are redirected to login by AuthProvider; keep the
  // overlay up during that transient state instead of flashing the page.
  if (authLoading || !isAuthenticated || !router.isReady || loadingInfo) {
    return <LoadingOverlay />;
  }

  if (completedRedirectTo) {
    return (
      <ConsentPageWrapper>
        <Heading as="h1" size="xl" mb="2">
          Authorization Complete
        </Heading>
        <Callout status="success" mb="4">
          You can return to the application. This tab can stay open.
        </Callout>
        <Text as="p" size="md" color="text-mid" mb="4">
          If you were not redirected automatically, use the link below.
        </Text>
        <Button
          onClick={() => {
            window.location.assign(completedRedirectTo);
          }}
        >
          Open application
        </Button>
      </ConsentPageWrapper>
    );
  }

  const claimedName = info?.client?.clientName;
  const redirectDestination = getRedirectDestination(info?.redirectUri);
  const showDetails = !!info?.client && !fatalError;

  return (
    <ConsentPageWrapper>
      {showDetails ? (
        // `as="div"` rather than `as="p"`: global Bootstrap styling puts a
        // margin on <p> that fights the explicit spacing here.
        <Flex direction="column" align="center" mb="4">
          <Heading as="h1" size="xl" align="center" mb="1">
            {claimedName}
          </Heading>
          <Text as="div" size="lg" color="text-mid" align="center" mb="2">
            is requesting access to your GrowthBook account.
          </Text>
          <Text as="div" size="sm" color="text-low" align="center">
            Name provided by the application. GrowthBook does not verify
            application identity.
          </Text>
        </Flex>
      ) : (
        <Heading as="h1" size="xl" mb="4">
          Authorize Application
        </Heading>
      )}

      {error ? (
        <Callout status="error" mb="4">
          {error}
          {!verifiedRedirectUri ? (
            <Text as="div" mt="1">
              Close this page and start the connection again from the
              application.
            </Text>
          ) : null}
        </Callout>
      ) : null}

      {info && !fatalError ? (
        <Frame>
          {info.user ? (
            <>
              <Flex align="center" gap="3">
                <UserAvatar
                  size="md"
                  variant="soft"
                  color="gray"
                  name={info.user.name}
                  email={info.user.email}
                />
                <Box style={{ minWidth: 0 }}>
                  <Text as="div" size="sm" color="text-mid">
                    Signed in as
                  </Text>
                  <Text
                    as="div"
                    size="md"
                    weight="medium"
                    overflowWrap="anywhere"
                  >
                    {info.user.email}
                  </Text>
                </Box>
                <Box ml="auto" style={{ flexShrink: 0 }}>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={switchAccount}
                    loading={switching}
                    disabled={submitting}
                  >
                    Use a different account
                  </Button>
                </Box>
              </Flex>

              {ssoLogoutUrl ? (
                <Box mt="3">
                  <Callout status="info">
                    To switch accounts,{" "}
                    <Link href={ssoLogoutUrl}>
                      sign out of your identity provider
                    </Link>
                    , then restart the connection from the app or terminal that
                    opened this page.
                  </Callout>
                </Box>
              ) : null}

              <Separator size="4" my="4" />
            </>
          ) : null}

          {info.organizations && info.organizations.length > 0 ? (
            <Select
              label="Organization"
              value={orgId || undefined}
              setValue={chooseOrg}
              placeholder="Select an organization"
            >
              {info.organizations.map((o) => (
                <SelectItem key={o.id} value={o.id}>
                  {o.name}
                </SelectItem>
              ))}
            </Select>
          ) : (
            <NoOrganization
              onCreated={() => {
                void mutateInfo();
              }}
            />
          )}
        </Frame>
      ) : null}

      {info && !fatalError && orgLoaded ? (
        <Frame>
          <DefinitionsProvider>
            <PermissionsField
              holder="pat"
              value={permissions}
              setValue={setPermissions}
              allowed={allowed}
            />
          </DefinitionsProvider>
        </Frame>
      ) : null}

      {verifiedRedirectUri ? (
        <>
          <Frame>
            <Text as="div" size="md" weight="semibold" mb="3">
              What this allows
            </Text>
            <Flex direction="column" gap="3">
              <AccessItem icon={<PiUserCircle size={16} />}>
                Acting as you through the GrowthBook API
              </AccessItem>
              <AccessItem icon={<PiLock size={16} />}>
                Your password is never shared
              </AccessItem>
              <AccessItem icon={<PiArrowCounterClockwise size={16} />}>
                Works until you revoke it from{" "}
                <Link href="/account/personal-access-tokens">
                  Personal Access Tokens
                </Link>
              </AccessItem>
            </Flex>
          </Frame>

          {redirectDestination ? (
            <HelperText status="info" size="sm" mb="3">
              Authorizing or denying will return you to{" "}
              <Text
                as="span"
                size="inherit"
                weight="medium"
                mono
                overflowWrap="anywhere"
              >
                {redirectDestination}
              </Text>
              .
            </HelperText>
          ) : null}

          <Flex gap="3">
            <Button
              variant="soft"
              color="gray"
              size="lg"
              onClick={deny}
              disabled={submitting || !verifiedRedirectUri}
              style={{ flex: 1 }}
            >
              Deny
            </Button>
            <Button
              size="lg"
              onClick={approve}
              disabled={
                submitting ||
                !orgLoaded ||
                !isComplete(permissions) ||
                !!fatalError
              }
              loading={submitting}
              style={{ flex: 1 }}
            >
              Authorize
            </Button>
          </Flex>
        </>
      ) : null}
    </ConsentPageWrapper>
  );
}

// Authenticated page, but do not force an org context — the user picks org here.
OAuthAuthorizePage.noOrganization = true;
OAuthAuthorizePage.liteLayout = true;
