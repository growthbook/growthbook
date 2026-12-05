import { useEffect, useState } from "react";
import { getValidDate } from "shared/dates";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";

// How long after a verification email goes out to keep asking for a new token
const RECHECK_WINDOW_MS = 15 * 60 * 1000;

export function VerifyEmailBannerContainer() {
  const { emailVerificationRequired, email, accountCreatedAt, updateUser } =
    useUser();
  const { apiCall, refreshSession } = useAuth();
  // ponytail: lost on reload, when only the signup email's window applies.
  // Persist it if people reload while waiting for a re-sent email.
  const [sentAt, setSentAt] = useState(0);

  useEffect(() => {
    if (!emailVerificationRequired) return;

    const recheck = async () => {
      const lastEmail = Math.max(
        sentAt,
        accountCreatedAt ? getValidDate(accountCreatedAt).getTime() : 0,
      );
      // A new token is a call to the identity provider, so only ask for one
      // while an email is fresh. Otherwise re-read the session, which picks up
      // a token another tab already replaced.
      await refreshSession(Date.now() - lastEmail < RECHECK_WINDOW_MS).catch(
        () => undefined,
      );
      await updateUser();
    };

    recheck();
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, [
    emailVerificationRequired,
    accountCreatedAt,
    sentAt,
    refreshSession,
    updateUser,
  ]);

  if (!emailVerificationRequired) {
    return null;
  }

  return (
    <div className="contents pagecontents container mb-3">
      <Callout
        status="warning"
        action={
          <Button
            variant="outline"
            size="sm"
            disabled={sentAt > 0}
            onClick={async () => {
              await apiCall("/user/verification-email", { method: "POST" });
              setSentAt(Date.now());
            }}
          >
            {sentAt > 0 ? "Email sent" : "Re-send email"}
          </Button>
        }
      >
        <strong>Verify your email address.</strong> We sent a link to {email}.
      </Callout>
    </div>
  );
}
