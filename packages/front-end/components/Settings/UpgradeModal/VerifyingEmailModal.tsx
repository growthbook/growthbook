import router from "next/router";
import { useEffect, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { useUser } from "@/services/UserContext";
import { useAuth } from "@/services/auth";
import Modal from "@/ui/Modal";
import Callout from "@/ui/Callout";
import Link from "@/ui/Link";
import LicenseSuccessModal from "./LicenseSuccessModal";
import UpgradeModal from ".";

export default function VerifyingEmailModal() {
  const { apiCall } = useAuth();
  const { refreshOrganization, license } = useUser();

  const emailVerificationToken = String(
    router.query["email-verification-token"] || "",
  );

  const [verifyingEmail, setVerifyingEmail] = useState(
    !!emailVerificationToken,
  );

  const [verifyEmailSuccess, setVerifyEmailSuccess] = useState(false);
  const [verifyEmailError, setVerifyEmailError] = useState("");
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);

  useEffect(() => {
    if (!emailVerificationToken) return;
    setVerifyingEmail(true);

    apiCall(`/license/verify-email`, {
      method: "POST",
      body: JSON.stringify({
        emailVerificationToken,
      }),
    })
      .then(() => {
        setVerifyEmailSuccess(true);
        refreshOrganization();
        router.replace(router.pathname, router.pathname, { shallow: true });
      })
      .catch((e) => {
        setVerifyEmailError(e.message);
        console.error(e);
      });
  }, [apiCall, emailVerificationToken, refreshOrganization]);

  if (!verifyingEmail) return null;

  if (verifyEmailSuccess) {
    return (
      <LicenseSuccessModal
        plan={license?.plan === "enterprise" ? "Enterprise" : "Pro"}
        close={() => setVerifyingEmail(false)}
        header={"Account Verified"}
        isTrial={license?.isTrial}
      />
    );
  }

  if (showUpgradeModal) {
    router.replace(router.pathname, router.pathname, { shallow: true });
    return (
      <UpgradeModal
        close={() => setShowUpgradeModal(false)}
        source="verify email"
        commercialFeature={null}
      />
    );
  }

  // No way out while verifying: it ends in the success modal or an error.
  return (
    <Modal.Root
      open={true}
      onOpenChange={() => {}}
      size="md"
      hasDescription={false}
      trackingEventModalType=""
    >
      <Modal.Header>
        <Modal.Title>Verifying your account...</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {verifyEmailError ? (
          <Flex direction="column" gap="4">
            <Box>
              There was an error trying to verify your email. Please{" "}
              <Link onClick={() => setShowUpgradeModal(true)}>try again</Link>.
            </Box>
            <Callout status="error">{verifyEmailError}</Callout>
          </Flex>
        ) : (
          <Box>Please be patient while we verify your account.</Box>
        )}
      </Modal.Body>
    </Modal.Root>
  );
}
