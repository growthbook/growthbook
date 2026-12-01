import { ReactNode, useInsertionEffect, useState } from "react";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import LoadingOverlay from "@/components/LoadingOverlay";
import PylonLoader from "@/components/Auth/PylonLoader";
import InAppHelp from "@/components/Auth/legacy/InAppHelp";
import Layout from "./Layout";
import LayoutLite from "./LayoutLite";
import LegacyLayout from "./legacy/Layout";
import LegacyLayoutLite from "./legacy/LayoutLite";
import { NEW_SHELL_CLASS } from "./constants";
import { NewAppShellContext, useNewAppShell } from "./newAppShellContext";

export { useNewAppShell };

// Decides once per mount; ProtectedPage remounts it with each org.
export function AppShellProvider({
  organizationRequired,
  children,
}: {
  // Pages that render without an org have no shell and keep the old sizes.
  organizationRequired: boolean;
  children: ReactNode;
}) {
  const { ready: userReady, newAppShell: orgNewAppShell } = useUser();
  const { orgId, organizations } = useAuth();
  // The back-end evaluates the flag and answers with the org (GET
  // /organization), so there is nothing more to wait for. A user with no
  // org gets the old shell.
  let answer: boolean | null = null;
  if (userReady) {
    if (orgId) answer = orgNewAppShell;
    else if (!organizations?.length) answer = false;
  }

  // The first answer holds: a refetched org with a changed one applies on
  // the next load.
  const [newShell, setNewShell] = useState(answer);
  if (newShell === null && answer !== null) setNewShell(answer);

  // An insertion effect, so the class is on before any layout effect under
  // the shell measures against the header.
  useInsertionEffect(() => {
    if (newShell === null) return;
    const root = document.documentElement;
    root.classList.toggle(NEW_SHELL_CLASS, newShell && organizationRequired);
    return () => root.classList.remove(NEW_SHELL_CLASS);
  }, [newShell, organizationRequired]);

  return (
    <NewAppShellContext.Provider value={newShell}>
      {children}
    </NewAppShellContext.Provider>
  );
}

export function AppShellGate({ children }: { children: ReactNode }) {
  return useNewAppShell() === null ? <LoadingOverlay /> : <>{children}</>;
}

export function AppShellLayout({ lite }: { lite: boolean }) {
  const newShell = useNewAppShell();
  if (newShell === null) return null;
  if (lite) return newShell ? <LayoutLite /> : <LegacyLayoutLite />;
  return newShell ? <Layout /> : <LegacyLayout />;
}

export function AppShellHelp() {
  const newShell = useNewAppShell();
  if (newShell === null) return null;
  return newShell ? <PylonLoader /> : <InAppHelp />;
}
