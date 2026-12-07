import { useEffect, useState } from "react";
import { Box } from "@radix-ui/themes";
import { getValidDate } from "shared/dates";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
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
  const [error, setError] = useState<string | null>(null);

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
    };

    recheck();
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, [emailVerificationRequired, accountCreatedAt, sentAt, refreshSession]);

  // `apiCall` changes once a new token is committed. Re-reading the user
  // before then would send the old, unverified token.
  useEffect(() => {
    if (emailVerificationRequired) updateUser();
  }, [emailVerificationRequired, apiCall, updateUser]);

  if (!emailVerificationRequired) {
    return null;
  }

  return (
    <Box className="contents pagecontents container" mb="3">
      <Callout
        status="warning"
        action={
          <Button
            variant="outline"
            size="sm"
            setError={setError}
            onClick={async () => {
              await apiCall("/user/verification-email", { method: "POST" });
              setSentAt(Date.now());
            }}
          >
            Re-send email
          </Button>
        }
      >
        <strong>Verify your email address.</strong> Until you do, you can&apos;t
        invite teammates, add a Data Source, create API keys or webhooks, or
        upgrade. We sent a link to {email}.
        {sentAt > 0 && !error && (
          <HelperText status="success" mt="1">
            Email sent. Check your inbox and spam folder.
          </HelperText>
        )}
        {error && (
          <HelperText status="error" mt="1">
            {error}
          </HelperText>
        )}
      </Callout>
    </Box>
  );
}
