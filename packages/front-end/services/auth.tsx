import React, {
  useState,
  useEffect,
  useContext,
  ReactElement,
  ReactNode,
  useCallback,
  useRef,
} from "react";
import { useRouter } from "next/router";
import { OrganizationInterface } from "shared/types/organization";
import { NonJsonResponseError } from "shared/util";
import {
  IdTokenResponse,
  UnauthenticatedResponse,
} from "shared/types/sso-connection";
import { setUser as sentrySetUser } from "@sentry/nextjs";
import { Box, Flex } from "@radix-ui/themes";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import ApiWarningModal from "@/components/ApiWarningModal";
import { DocLink } from "@/components/DocLink";
import Welcome from "@/components/Auth/Welcome";
import { useSessionStorage } from "@/hooks/useSessionStorage";
import type { InitialPlanOptions } from "@/components/Auth/SelectInitialPlan";
import Callout from "@/ui/Callout";
import { getApiHost, getAppOrigin, isCloud, isSentryEnabled } from "./env";
import { getGrowthBookTrackingHeaders } from "./utils";
import { useProject, LOCALSTORAGE_PROJECT_KEY } from "./DefinitionsContext";
import { captureAttribution } from "./attribution-capture";
import { recordLastActive } from "./last-active-cookie";
import { ApiCallError } from "./apiCallError";
import { isSameOriginRelativePath } from "./redirectPath";

export type UserOrganizations = { id: string; name: string }[];
// eslint-disable-next-line
type ErrorHandler = (responseData: any) => void;
export type ApiCallType<T> = (
  url: string,
  options?: RequestInit,
  errorHandler?: ErrorHandler,
) => Promise<T>;

// Append the ignoreWarnings flag so the server skips soft warnings on retry.
export function appendIgnoreWarnings(url: string): string {
  return url + (url.includes("?") ? "&" : "?") + "ignoreWarnings=true";
}

// The REST API (/api/v*) authenticates with the Authorization header and
// allows any CORS origin, so cross-origin requests must carry no credentials;
// a same-origin API may sit behind a cookie-authenticated proxy, so send them.
export function isExternalApiPath(url: string): boolean {
  return /^\/api\/v\d/.test(url);
}

export interface AuthContextValue {
  isAuthenticated: boolean;
  loading: boolean;
  logout: () => Promise<void>;
  apiCall: <T>(
    url: string | null,
    options?: RequestInit,
    errorHandler?: ErrorHandler,
  ) => Promise<T>;
  fetchRaw: (url: string, options?: RequestInit) => Promise<Response>;
  // Re-read the session token; `force` asks the identity provider for a new one
  refreshSession: (force?: boolean) => Promise<void>;
  // Show the global "Save anyway?" dialog; resolves true if the user proceeds.
  confirmIgnoreWarnings: (warnings: string[]) => Promise<boolean>;
  ssoConnectionId: string;
  orgId: string | null;
  setOrgId?: (orgId: string) => void;
  organizations?: UserOrganizations;
  setOrganizations?: (orgs: UserOrganizations, superAdmin: boolean) => void;
  specialOrg?: null | Partial<OrganizationInterface>;
  setOrgName?: (name: string) => void;
  setSpecialOrg?: (org: null | Partial<OrganizationInterface>) => void;
  initialPlanSelection?: InitialPlanOptions;
  setInitialPlanSelection?: (value: InitialPlanOptions) => void;
  initialPlanFromUrl?: InitialPlanOptions;
}

export const AuthContext = React.createContext<AuthContextValue>({
  isAuthenticated: false,
  loading: true,
  logout: async () => {
    /* do nothing  */
  },
  apiCall: async () => {
    // eslint-disable-next-line
    let x: any;
    return x;
  },
  fetchRaw: async () => new Response(),
  refreshSession: async () => {
    /* do nothing  */
  },
  confirmIgnoreWarnings: async () => false,
  ssoConnectionId: "",
  orgId: null,
});

export const useAuth = (): AuthContextValue => useContext(AuthContext);

const passthroughQueryParams = ["hypgen", "hypothesis"];

// Only run one refresh operation at a time
let _currentRefreshOperation: null | Promise<
  UnauthenticatedResponse | IdTokenResponse | { error: Error }
> = null;
async function refreshToken(force = false) {
  if (!_currentRefreshOperation) {
    let url = getApiHost() + "/auth/refresh";

    // If this is an IdP-initiated Enterprise SSO login on Cloud
    // Send a hint to the back-end with the SSO Connection ID
    // This way, we can bypass several steps - "Login with Enterprise SSO", enter email, etc.
    if (isCloud()) {
      const params = new URL(window.location.href).searchParams;
      const ssoId = params.get("ssoId");
      if (ssoId) {
        url += "?ssoId=" + ssoId;
      }
    }

    const searchParams = new URLSearchParams(window.location.search);
    searchParams.forEach((v, k) => {
      if (passthroughQueryParams.includes(k)) {
        url += `${url.indexOf("?") > -1 ? "&" : "?"}${k}=${v}`;
      }
    });

    // Ask for a new token even if the current one hasn't expired
    if (force) {
      url += `${url.indexOf("?") > -1 ? "&" : "?"}force=1`;
    }

    _currentRefreshOperation = fetch(url, {
      method: "POST",
      credentials: "include",
    })
      .then((res) => {
        if (!res.ok) {
          // try parsing json to get an error message
          return res
            .json()
            .then(async (data) => {
              throw new Error(data?.message || "Error connecting to the API");
            })
            .catch((e) => {
              throw new Error(e.message);
            });
        }
        return res.json();
      })
      .catch((e) => {
        return { error: e };
      });
    _currentRefreshOperation.finally(() => {
      _currentRefreshOperation = null;
    });
  }

  const data = await _currentRefreshOperation;

  if ("error" in data) {
    throw data.error;
  }

  return data;
}

const isLocal = (url: string) => url.includes("localhost");

const isUnregisteredCloudUser = () => {
  if (!isCloud()) return false;

  try {
    const currentProject = window.localStorage.getItem(
      LOCALSTORAGE_PROJECT_KEY,
    );
    return currentProject === null;
  } catch (_) {
    return true;
  }
};

const addCloudRegisterParam = (uri: string) => {
  const url = new URL(uri);
  url.searchParams.append("screen_hint", "signup");
  return url.toString();
};

export const INITIAL_PLAN_SELECTION_SESSION_KEY = "gb-initial-plan-selection";
// The ?plan= value from the URL. Kept apart from the selection, which changes
// when the user picks a different plan, so events can be grouped by it.
export const INITIAL_PLAN_FROM_URL_SESSION_KEY = "gb-initial-plan-from-url";

function getDetailedError(error: string): string | ReactElement {
  const curUrl = window.location.origin;
  if (!isCloud()) {
    // Using a custom domain to access the app, but env variables are still localhost
    if (
      !isLocal(curUrl) &&
      (isLocal(getApiHost()) || isLocal(getAppOrigin()))
    ) {
      return (
        <div>
          <div>
            <strong>{error}.</strong>
          </div>{" "}
          It looks like you are using a custom domain. Make sure to set the
          environment variables{" "}
          <code className="font-weight-bold">APP_ORIGIN</code> and{" "}
          <code className="font-weight-bold">API_HOST</code>.{" "}
          <DocLink useRadix={false} docSection="config_domains_and_ports">
            View docs
          </DocLink>
        </div>
      );
    }
  }
  return error;
}

// Logout that always works, even if the user wasn't fully authenticated properly
export async function safeLogout() {
  const res = await fetch(getApiHost() + `/auth/logout`, {
    method: "POST",
    credentials: "include",
  });
  const json = await res.json();
  await redirectWithTimeout(json?.redirectURI || window.location.origin);
}

// Ends this session and starts sign-in through an Enterprise SSO connection.
// Skips the current IdP's logout page, which would drop the ssoId hint.
export async function switchToSSO(ssoConnectionId: string) {
  await fetch(getApiHost() + `/auth/logout`, {
    method: "POST",
    credentials: "include",
  });
  await redirectWithTimeout(
    `${window.location.origin}/?ssoId=${encodeURIComponent(ssoConnectionId)}`,
  );
}

// Where to land once login completes; only a same-origin relative path is trusted
export function getPostAuthRedirectPath({ consume = false } = {}): string {
  try {
    const path = window.sessionStorage.getItem("postAuthRedirectPath") ?? "/";
    if (consume) {
      window.sessionStorage.removeItem("postAuthRedirectPath");
    }
    return isSameOriginRelativePath(path) ? path : "/";
  } catch (e) {
    return "/";
  }
}

export function savePostAuthRedirectPath() {
  try {
    window.sessionStorage.setItem(
      "postAuthRedirectPath",
      window.location.pathname + (window.location.search || ""),
    );
  } catch (e) {
    // ignore
  }
}

export async function redirectWithTimeout(url: string, timeout: number = 5000) {
  // If the URL is the same as the current one, do a reload instead
  // This is the only way to force the page to refresh if the URL contains a hash
  // TODO: this will still break if the paths are identical, but only the hash changed
  if (url === window.location.href) {
    window.location.reload();
  } else {
    window.location.href = url;
  }

  await new Promise((resolve) => setTimeout(resolve, timeout));
}

export const AuthProvider: React.FC<{
  exitOnNoAuth?: boolean;
  children: ReactNode;
}> = ({ exitOnNoAuth = true, children }) => {
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState("");
  const [ssoConnectionId, setSsoConnectionId] = useState("");
  const [orgId, setOrgId] = useState<string | null>(null);
  const [organizations, setOrganizations] = useState<UserOrganizations>([]);
  const [specialOrg, setSpecialOrg] =
    useState<Partial<OrganizationInterface> | null>(null);
  const [authComponent, setAuthComponent] = useState<ReactElement | null>(null);
  const [initError, setInitError] = useState("");
  const [sessionError, setSessionError] = useState(false);
  // Pending soft-warning requests, batched so concurrent ones share one dialog.
  const pendingWarnings = useRef<
    { warnings: string[]; resolve: (proceed: boolean) => void }[]
  >([]);
  const [currentWarnings, setCurrentWarnings] = useState<string[] | null>(null);
  const [initialPlanSelection, setInitialPlanSelection] =
    useSessionStorage<InitialPlanOptions>(
      INITIAL_PLAN_SELECTION_SESSION_KEY,
      "",
    );
  const [initialPlanFromUrl, setInitialPlanFromUrl] =
    useSessionStorage<InitialPlanOptions>(
      INITIAL_PLAN_FROM_URL_SESSION_KEY,
      "",
    );
  const router = useRouter();
  const initialOrgId = router.query.org ? router.query.org + "" : null;

  const [, setProject] = useProject();

  async function init() {
    if (typeof window !== "undefined") {
      // Capture marketing attribution into gb_attr cookie before any OAuth
      // redirect. Handles direct app landings (e.g. paid ads pointing at
      // app.growthbook.io). The Webflow site sets the same cookie for users
      // arriving via the marketing funnel.
      captureAttribution();

      const plan = new URLSearchParams(window.location.search).get("plan");
      if ((plan === "pro" || plan === "starter") && isCloud()) {
        setInitialPlanSelection(plan);
        setInitialPlanFromUrl(plan);
      }
    }
    // The verification email links back here with these parameters
    const params =
      typeof window !== "undefined"
        ? new URLSearchParams(window.location.search)
        : null;
    const emailVerified = !!params?.has("emailVerified");
    const verifiedEmail = params?.get("email");
    if (emailVerified && verifiedEmail && isCloud()) {
      // This browser may have no session, so tell the user's other sessions
      // to fetch a new token
      await fetch(getApiHost() + "/auth/email-verified", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: verifiedEmail }),
      }).catch(() => undefined);
    }
    const resp = await refreshToken(emailVerified);
    if ("token" in resp) {
      // Let the marketing site and docs know this browser uses the app
      recordLastActive();
      setInitError("");
      setToken(resp.token);
      if (resp.ssoConnectionId) {
        setSsoConnectionId(resp.ssoConnectionId);
      }
      setLoading(false);
    } else if (!exitOnNoAuth) {
      setInitError("");
      setLoading(false);
    } else if ("redirectURI" in resp) {
      if (resp.confirm) {
        setAuthComponent(
          <ModalStandard
            trackingEventModalType=""
            open={true}
            header="Sign In Required"
            submit={async () => {
              savePostAuthRedirectPath();
              await redirectWithTimeout(resp.redirectURI);
            }}
            close={async () => {
              await safeLogout();
            }}
            cta="Sign In"
          >
            You must sign in with your Enterprise SSO provider to continue.
          </ModalStandard>,
        );
      } else {
        savePostAuthRedirectPath();

        // Don't need to confirm, just redirect immediately
        if (isUnregisteredCloudUser()) {
          window.location.href = addCloudRegisterParam(resp.redirectURI);
        } else {
          window.location.href = resp.redirectURI;
        }
      }
    } else if ("showLogin" in resp) {
      setLoading(false);
      setAuthComponent(
        <Welcome
          firstTime={resp.newInstallation}
          onSuccess={(t, pid) => {
            setToken(t);
            if (pid) {
              setProject(pid);
            }
            setAuthComponent(null);
          }}
        />,
      );
    } else {
      console.log(resp);
      throw new Error("Unknown refresh response");
    }
  }

  // Start auth flow to get an id token
  useEffect(() => {
    init().catch((e) => {
      setInitError(e.message);
      console.error(e);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const orgList = [...organizations];
  // @ts-expect-error TS(2345) If you come across this, please fix it!: Argument of type 'string | undefined' is not assig... Remove this comment to see the full error message
  if (specialOrg && !orgList.map((o) => o.id).includes(specialOrg.id)) {
    orgList.push({
      // @ts-expect-error TS(2322) If you come across this, please fix it!: Type 'string | undefined' is not assignable to typ... Remove this comment to see the full error message
      id: specialOrg.id,
      // @ts-expect-error TS(2322) If you come across this, please fix it!: Type 'string | undefined' is not assignable to typ... Remove this comment to see the full error message
      name: specialOrg.name,
    });
  }

  const _makeApiCall = useCallback(
    async (url: string, token: string, options: RequestInit = {}) => {
      const init = { ...options };
      init.headers = init.headers || {};
      init.headers["Authorization"] = `Bearer ${token}`;
      init.credentials = isExternalApiPath(url) ? "same-origin" : "include";

      if (init.body && !init.headers["Content-Type"]) {
        init.headers["Content-Type"] = "application/json";
      }

      if (orgId && !init.headers["X-Organization"]) {
        init.headers["X-Organization"] = orgId;
      }

      Object.assign(
        init.headers,
        getGrowthBookTrackingHeaders(router.pathname),
      );

      const response = await fetch(getApiHost() + url, init);

      const contentType = response.headers.get("Content-Type");

      let responseData;

      if (contentType && contentType.startsWith("image/")) {
        responseData = await response.blob();
      } else {
        try {
          responseData = await response.json();
        } catch (e) {
          throw new NonJsonResponseError(response.status);
        }
        if (
          !response.ok &&
          responseData &&
          typeof responseData === "object" &&
          typeof responseData.status !== "number"
        ) {
          responseData.status = response.status;
        }
      }

      return responseData;
    },
    [orgId, router.pathname],
  );

  const fetchRaw = useCallback(
    async (url: string, options: RequestInit = {}): Promise<Response> => {
      const init = { ...options };
      init.headers = init.headers || {};
      init.headers["Authorization"] = `Bearer ${token}`;

      if (!init.credentials) {
        init.credentials = isExternalApiPath(url) ? "same-origin" : "include";
      }

      if (init.body && !init.headers["Content-Type"]) {
        init.headers["Content-Type"] = "application/json";
      }

      if (orgId && !init.headers["X-Organization"]) {
        init.headers["X-Organization"] = orgId;
      }

      Object.assign(
        init.headers,
        getGrowthBookTrackingHeaders(router.pathname),
      );

      const response = await fetch(getApiHost() + url, init);

      if (response.status === 401) {
        try {
          const errorData = await response
            .clone()
            .json()
            .catch(() => null);
          if (errorData?.message === "jwt expired") {
            const resp = await refreshToken();
            if ("token" in resp) {
              setToken(resp.token);
              if (resp.ssoConnectionId) {
                setSsoConnectionId(resp.ssoConnectionId);
              }
              init.headers["Authorization"] = `Bearer ${resp.token}`;
              return fetch(getApiHost() + url, init);
            } else if ("redirectURI" in resp) {
              savePostAuthRedirectPath();
              await redirectWithTimeout(resp.redirectURI);
            }
            setSessionError(true);
            throw new Error(
              "Your session has expired. Refresh the page to continue.",
            );
          }
        } catch (e) {
          if (e instanceof Error && e.message.includes("session has expired")) {
            throw e;
          }
          console.error("Token refresh failed for 401 response:", e);
        }
      }

      return response;
    },
    [orgId, token, router.pathname],
  );

  // Register a warning request; all pending requests share one dialog.
  const confirmIgnoreWarnings = useCallback((warnings: string[]) => {
    return new Promise<boolean>((resolve) => {
      pendingWarnings.current.push({ warnings, resolve });
      setCurrentWarnings([
        ...new Set(pendingWarnings.current.flatMap((w) => w.warnings)),
      ]);
    });
  }, []);

  // Resolve every pending warning with the same choice and close the dialog.
  const resolveWarnings = useCallback((proceed: boolean) => {
    const pending = pendingWarnings.current;
    pendingWarnings.current = [];
    setCurrentWarnings(null);
    pending.forEach((w) => w.resolve(proceed));
  }, []);

  const apiCall = useCallback(
    async (
      url: string | null,
      options: RequestInit = {},
      errorHandler: ErrorHandler | null = null,
    ) => {
      if (typeof url !== "string") return;

      let responseData = await _makeApiCall(url, token, options);

      // The API rejects an unverified token once the user has verified their
      // email (in another tab or on another device). A current one fixes it.
      // Concurrent calls share one refresh; each retries once.
      if (responseData.status === 406) {
        const resp = await refreshToken(true).catch(() => null);
        if (resp && "token" in resp && resp.token !== token) {
          setToken(resp.token);
          responseData = await _makeApiCall(url, resp.token, options);
        }
      }

      if (responseData.status && responseData.status >= 400) {
        // Id token expired, try silently refreshing and doing the API call again
        if (responseData.message === "jwt expired") {
          const resp = await refreshToken();
          if ("token" in resp) {
            setToken(resp.token);
            if (resp.ssoConnectionId) {
              setSsoConnectionId(resp.ssoConnectionId);
            }
            responseData = await _makeApiCall(url, resp.token, options);
            // Still failing; keep the status so callers can tell a 404
            if (responseData.status && responseData.status >= 400) {
              throw new ApiCallError(responseData);
            }
            return responseData;
          } else if ("redirectURI" in resp) {
            savePostAuthRedirectPath();
            // Don't need to confirm, just redirect immediately
            await redirectWithTimeout(resp.redirectURI);
          }
          setSessionError(true);
          throw new Error(
            "Your session has expired. Refresh the page to continue.",
          );
        }

        // Soft warning: let the user acknowledge, then re-submit ignoring warnings.
        if (
          responseData.status === 422 &&
          Array.isArray(responseData.warnings)
        ) {
          const proceed = await confirmIgnoreWarnings(responseData.warnings);
          if (proceed) {
            responseData = await _makeApiCall(
              appendIgnoreWarnings(url),
              token,
              options,
            );
            if (responseData.status && responseData.status >= 400) {
              if (errorHandler) {
                errorHandler(responseData);
              }
              throw new ApiCallError(responseData);
            }
            return responseData;
          }
          throw new Error(responseData.message || "Action cancelled");
        }

        if (errorHandler) {
          errorHandler(responseData);
        }
        throw new ApiCallError(responseData);
      }

      return responseData;
    },
    [token, _makeApiCall, confirmIgnoreWarnings],
  );

  const refreshSession = useCallback(async (force = false) => {
    const resp = await refreshToken(force);
    if ("token" in resp) {
      setToken(resp.token);
    }
  }, []);

  const wrappedSetOrganizations = useCallback(
    (orgs: UserOrganizations, superAdmin: boolean) => {
      setOrganizations(orgs);
      if (orgId && orgs.map((o) => o.id).includes(orgId)) {
        return;
      } else if (specialOrg?.id === orgId) {
        return;
      } else if (
        !orgId &&
        initialOrgId &&
        orgs.map((o) => o.id).includes(initialOrgId)
      ) {
        setOrgId(initialOrgId);
        return;
      }

      if (orgs.length > 0) {
        try {
          const pickedOrg = localStorage.getItem("gb-last-picked-org");
          if (
            pickedOrg &&
            !router.query.org &&
            (superAdmin ||
              orgs.map((o) => o.id).includes(JSON.parse(pickedOrg)))
          ) {
            setOrgId(JSON.parse(pickedOrg));
          } else {
            setOrgId(orgs[0].id);
          }
        } catch (e) {
          setOrgId(orgs[0].id);
        }
      }
    },
    [initialOrgId, orgId, router.query.org, specialOrg?.id],
  );

  if (initError) {
    return (
      <ModalStandard
        trackingEventModalType=""
        open={true}
        // No way out but retrying.
        close={() => {}}
        closeCta={null}
        header={
          <img
            alt="GrowthBook"
            src="/logo/growthbook-logo.png"
            style={{ height: 40 }}
          />
        }
        cta="Try Again"
        submit={async () => {
          try {
            await init();
          } catch (e) {
            setInitError(e.message);
            console.error(e);
            throw new Error("Still receiving error");
          }
        }}
      >
        <Flex direction="column" gap="4">
          <Box>
            <Box>
              Error connecting to the GrowthBook API at{" "}
              <code>{getApiHost()}</code>.
            </Box>
            <Box>Received the following error message:</Box>
          </Box>
          <Callout status="error">{getDetailedError(initError)}</Callout>
        </Flex>
      </ModalStandard>
    );
  }

  if (sessionError) {
    return (
      <ModalStandard
        trackingEventModalType=""
        open={true}
        // No way out but signing back in.
        close={() => {}}
        closeCta={null}
        header="You've Been Logged Out"
        cta="OK"
        submit={async () => {
          await redirectWithTimeout(window.location.href);
        }}
      >
        Sign back in to keep using GrowthBook
      </ModalStandard>
    );
  }

  return (
    <AuthContext.Provider
      value={{
        isAuthenticated: !!token,
        loading,
        logout: async () => {
          const res: { redirectURI: string } = await apiCall(`/auth/logout`, {
            method: "POST",
            credentials: "include",
          });
          setOrgId(null);
          setOrganizations([]);
          setSpecialOrg(null);
          setToken("");
          setSsoConnectionId("");
          setInitialPlanSelection("");
          setInitialPlanFromUrl("");
          if (isSentryEnabled()) {
            sentrySetUser(null);
          }
          await redirectWithTimeout(res.redirectURI || window.location.origin);
        },
        apiCall,
        fetchRaw,
        refreshSession,
        confirmIgnoreWarnings,
        ssoConnectionId,
        orgId,
        setOrgId,
        organizations: orgList,
        setOrganizations: wrappedSetOrganizations,
        setOrgName: (name) => {
          const orgs = [...organizations];
          orgs.forEach((o, i) => {
            if (o.id === orgId) {
              orgs[i] = {
                ...o,
                name,
              };
            }
          });
          setOrganizations(orgs);
        },
        specialOrg,
        setSpecialOrg,
        initialPlanSelection,
        setInitialPlanSelection,
        initialPlanFromUrl,
      }}
    >
      <>
        {children}
        {authComponent}
        {currentWarnings && (
          <ApiWarningModal
            warnings={currentWarnings}
            onConfirm={() => resolveWarnings(true)}
            onCancel={() => resolveWarnings(false)}
          />
        )}
      </>
    </AuthContext.Provider>
  );
};
