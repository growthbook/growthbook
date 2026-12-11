import { useEffect, useState } from "react";
import { Box } from "@radix-ui/themes";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";

export function VerifyEmailBannerContainer() {
  const {
    emailVerificationRequired,
    emailVerificationRecheck,
    email,
    updateUser,
  } = useUser();
  const { apiCall, refreshSession } = useAuth();
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A new token is a call to the identity provider, so only ask for one when
  // the server says the verification link was opened
  useEffect(() => {
    if (emailVerificationRecheck) refreshSession(true).catch(() => undefined);
  }, [emailVerificationRecheck, refreshSession]);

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
              setSent(true);
            }}
          >
            Re-send email
          </Button>
        }
      >
        <strong>Verify your email address.</strong> Until you do, you can&apos;t
        invite teammates, add a Data Source, create API keys or webhooks, or
        upgrade. We sent a link to {email}.
        {sent && !error && (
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
