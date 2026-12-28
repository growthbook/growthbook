import { FC, ReactNode, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { useAuth, safeLogout, switchToSSO } from "@/services/auth";
import WatchProvider from "@/services/WatchProvider";
import { UserContextProvider, useUser } from "@/services/UserContext";
import { isCloud } from "@/services/env";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import LoadingOverlay from "./LoadingOverlay";
import CreateOrJoinOrganization from "./Auth/CreateOrJoinOrganization";
import SelectInitialPlan from "./Auth/SelectInitialPlan";
import { AppShellHelp, AppShellProvider } from "./Layout/AppShell";
import MfaRequired from "./Auth/MfaRequired";
import TopNavLite from "./Layout/TopNavLite";

const LoggedInPageGuard = ({
  children,
  organizationRequired,
}: {
  children: ReactNode;
  organizationRequired: boolean;
}) => {
  const {
    error,
    requiredSSOConnectionId,
    userSuspended,
    mfaRequired,
    ready,
    organization,
  } = useUser();
  const { organizations } = useAuth();
  // Held here so enrolling, which clears mfaRequired, can't unmount unsaved codes
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  // Pages that don't need an org (e.g. accepting an invitation) still work
  if (recoveryCodes || (mfaRequired && organizationRequired)) {
    return (
      <MfaRequired recoveryCodes={recoveryCodes} onEnabled={setRecoveryCodes} />
    );
  }

  if (error && !mfaRequired) {
    return (
      <div>
        <TopNavLite />
        <main className="container">
          <div className="mt-5 pt-5">
            <div
              className="appbox p-4"
              style={{ maxWidth: 500, margin: "auto" }}
            >
              <h3 className="mb-3">
                {requiredSSOConnectionId
                  ? "Enterprise SSO Required"
                  : userSuspended
                    ? "Account Suspended"
                    : "Something Went Wrong"}
              </h3>
              <Callout status={requiredSSOConnectionId ? "info" : "error"}>
                {error}
              </Callout>
              <Flex justify="end" align="center" gap="3" mt="3">
                {userSuspended ? (
                  <Button color="red" onClick={safeLogout}>
                    Log out
                  </Button>
                ) : requiredSSOConnectionId ? (
                  <>
                    <Button variant="ghost" onClick={safeLogout}>
                      Log out
                    </Button>
                    <Button
                      onClick={() => switchToSSO(requiredSSOConnectionId)}
                    >
                      Sign in with Enterprise SSO
                    </Button>
                  </>
                ) : (
                  <>
                    <Button color="red" onClick={safeLogout}>
                      Log out
                    </Button>
                    <Button
                      variant="ghost"
                      onClick={() => window.location.reload()}
                    >
                      Reload
                    </Button>
                  </>
                )}
              </Flex>
            </div>
          </div>
        </main>
      </div>
    );
  }

  // Waiting for initial authentication
  if (!ready) {
    return <LoadingOverlay />;
  }

  // This page doesn't require an organization to load (e.g. accept invitation)
  if (!organizationRequired) {
    return <>{children}</>;
  }

  // Still waiting to fetch current user/org details
  if ((organizations || []).length > 0 && !Object.keys(organization).length) {
    return <LoadingOverlay />;
  }

  return <>{children}</>;
};

const InitialPlanGate: FC<{ children: ReactNode }> = ({ children }) => {
  const { effectiveAccountPlan } = useUser();
  const { initialPlanSelection } = useAuth();
  const initialPlanSelectionEnabled = useFeatureIsOn("pro-signup-flow");

  const hasExistingPaidPlan =
    !!effectiveAccountPlan &&
    ["pro", "pro_sso", "enterprise"].includes(effectiveAccountPlan);

  const showSelectPlanFlow =
    initialPlanSelectionEnabled &&
    !!initialPlanSelection &&
    isCloud() &&
    !hasExistingPaidPlan;

  if (showSelectPlanFlow) return <SelectInitialPlan />;
  return <>{children}</>;
};

const ProtectedPage: React.FC<{
  organizationRequired: boolean;
  children: ReactNode;
}> = ({ children, organizationRequired }) => {
  const { orgId } = useAuth();

  return (
    <UserContextProvider key={orgId}>
      <AppShellProvider
        key={String(organizationRequired)}
        organizationRequired={organizationRequired}
      >
        <LoggedInPageGuard organizationRequired={organizationRequired}>
          <AppShellHelp />
          {!organizationRequired ? (
            <>{children}</>
          ) : orgId ? (
            <InitialPlanGate>
              <WatchProvider>{children}</WatchProvider>
            </InitialPlanGate>
          ) : (
            <CreateOrJoinOrganization />
          )}
        </LoggedInPageGuard>
      </AppShellProvider>
    </UserContextProvider>
  );
};

export default ProtectedPage;
