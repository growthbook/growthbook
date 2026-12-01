import { ReactNode, useEffect, useRef, useState } from "react";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import LoadingOverlay from "@/components/LoadingOverlay";
import PylonLoader from "@/components/Auth/PylonLoader";
import InAppHelp from "@/components/Auth/legacy/InAppHelp";
import Layout from "./Layout";
import LayoutLite from "./LayoutLite";
import LegacyLayout from "./legacy/Layout";
import LegacyLayoutLite from "./legacy/LayoutLite";
import { NewAppShellContext, useNewAppShell } from "./newAppShellContext";

export { useNewAppShell };

// Sets the new shell's sizes in global.scss.
const NEW_SHELL_CLASS = "app-shell-new";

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
  const [newShell, setNewShell] = useState<boolean | null>(null);
  const decided = useRef(false);

  // The back-end evaluates the flag and answers with the org (GET
  // /organization), so there is nothing more to wait for. A user with no
  // org gets the old shell.
  let answer: boolean | null = null;
  if (userReady) {
    if (orgId) answer = orgNewAppShell;
    else if (!organizations?.length) answer = false;
  }

  // Once: a refetched org with a changed answer applies on the next load.
  useEffect(() => {
    if (answer === null || decided.current) return;
    decided.current = true;
    // Before the shell renders, so nothing under it measures the wrong
    // header; the effect below only keeps it in step.
    document.documentElement.classList.toggle(
      NEW_SHELL_CLASS,
      answer && organizationRequired,
    );
    setNewShell(answer);
  }, [answer, organizationRequired]);

  useEffect(() => {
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
