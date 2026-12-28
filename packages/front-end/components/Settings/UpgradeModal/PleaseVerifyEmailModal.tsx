import { useEffect, useState } from "react";
import { FaCheckCircle } from "react-icons/fa";
import { Box, Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import { useUser } from "@/services/UserContext";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import LoadingSpinner from "@/components/LoadingSpinner";
import { useAuth } from "@/services/auth";
import track from "@/services/track";

interface Props {
  close: () => void;
  plan: "Pro" | "Enterprise";
  isTrial: boolean;
  reenterEmail: () => void;
  error?: string;
}

export default function PleaseVerifyEmailModal({
  plan,
  close,
  isTrial,
  reenterEmail,
  error: externalError,
}: Props) {
  const { license } = useUser();
  const { apiCall } = useAuth();

  const [error, setError] = useState<string>("");
  const [loading, setLoading] = useState<boolean>(false);
  const [success, setSuccess] = useState<boolean>(false);

  useEffect(() => {
    track("View Verify Email Modal", { plan: plan });
  }, [plan]);

  useEffect(() => {
    setError(externalError || "");
  }, [externalError]);

  const resendVerificationEmail = async () => {
    if (loading) return;
    setError("");
    setLoading(true);
    setSuccess(false);
    try {
      await apiCall<{
        status: number;
        message?: string;
      }>(`/license/resend-verification-email`, {
        method: "POST",
      });

      setSuccess(true);
      setLoading(false);
    } catch (e) {
      setLoading(false);
      setError("Failed to send verification email: " + e.message);
    }
  };

  return (
    <ModalStandard
      trackingEventModalType=""
      open={true}
      closeCta="Close"
      close={close}
      size="md"
      header="Verify your email address"
    >
      <Flex direction="column" gap="4">
        {error ? <Callout status="error">{error}</Callout> : null}
        <Box>
          <Box>
            <b>Thanks for signing up!</b>
          </Box>
          <Box>
            Check your email for a verification link. Clicking the link will
            activate your{" "}
            {isTrial
              ? `free 14-day ${plan} plan trial`
              : `${plan} subscription`}
            .
          </Box>
        </Box>
        <Text as="div" color="text-mid">
          Don&apos;t see an email in the inbox of {license?.email}? Check your
          spam folder, {loading && <LoadingSpinner />}{" "}
          {success && <FaCheckCircle size={18} className="text-success" />}{" "}
          <Link onClick={resendVerificationEmail} disabled={loading}>
            {loading ? "sending" : "resend"}
          </Link>{" "}
          email, <Link onClick={reenterEmail}>re-enter</Link> your email
          address, or{" "}
          <Link href="mailto:support@growthbook.io" external>
            contact&nbsp;support
          </Link>
          .
        </Text>
      </Flex>
    </ModalStandard>
  );
}
