import { useState } from "react";
import { Flex } from "@radix-ui/themes";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import TextField from "@/ui/TextField";
import { useModalContext } from "@/ui/Modal";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Button from "@/ui/Button";
import Callout from "@/ui/Callout";
import Text from "@/ui/Text";
import MfaEnrollment from "./MfaEnrollment";
import RecoveryCodes from "./RecoveryCodes";

function TurnOffMfaButton({
  body,
  ready,
  pending,
  setPending,
}: {
  body: string;
  ready: boolean;
  pending: boolean;
  setPending: (pending: boolean) => void;
}) {
  const { apiCall } = useAuth();
  const { setError, loading } = useModalContext();
  return (
    <Button
      variant="ghost"
      color="red"
      loading={pending}
      disabled={!ready || loading}
      onClick={async () => {
        setError(null);
        setPending(true);
        try {
          await apiCall("/user/mfa/disable", {
            method: "POST",
            body,
          });
          window.location.reload();
        } catch (e) {
          setError(e.message);
        }
        setPending(false);
      }}
    >
      Turn off MFA
    </Button>
  );
}

export default function MfaModal({ close }: { close: () => void }) {
  const { mfaEnabled, mfaRecoveryCodesRemaining = 0, updateUser } = useUser();
  const { apiCall } = useAuth();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [disabling, setDisabling] = useState(false);
  const [newCodes, setNewCodes] = useState<string[] | null>(null);
  // Turning MFA on swaps the session cookies, so leaving must reload
  const [enabledHere, setEnabledHere] = useState(false);
  const finish = () => (enabledHere ? window.location.reload() : close());
  const ready = !!password && !!code.trim();
  const body = JSON.stringify({ mfaCode: code, currentPassword: password });

  const shared = {
    open: true,
    close: finish,
    header: "Multi-Factor Authentication",
    trackingEventModalType: "mfa-settings",
    dismissible: false,
  };

  if (newCodes) {
    return (
      <ModalStandard
        {...shared}
        closeCta={null}
        cta="Done"
        submit={finish}
        autoCloseOnSubmit={false}
        trackOnSubmit={false}
      >
        <RecoveryCodes codes={newCodes} />
      </ModalStandard>
    );
  }

  if (!mfaEnabled) {
    return (
      <ModalStandard {...shared}>
        <MfaEnrollment
          onEnabled={(codes) => {
            setEnabledHere(true);
            setNewCodes(codes);
          }}
        />
      </ModalStandard>
    );
  }

  return (
    <ModalStandard
      {...shared}
      cta="Get new recovery codes"
      ctaEnabled={ready && !disabling}
      autoCloseOnSubmit={false}
      submit={async () => {
        const res = await apiCall<{ recoveryCodes: string[] }>(
          "/user/mfa/recovery-codes",
          { method: "POST", body },
        );
        setNewCodes(res.recoveryCodes);
        updateUser();
      }}
      secondaryAction={
        <TurnOffMfaButton
          body={body}
          ready={ready}
          pending={disabling}
          setPending={setDisabling}
        />
      }
    >
      <Flex direction="column" gap="3">
        <Text as="p">
          MFA is on for your account. You have{" "}
          <Text weight="semibold">{mfaRecoveryCodesRemaining}</Text> unused
          recovery {mfaRecoveryCodesRemaining === 1 ? "code" : "codes"}. Getting
          new codes stops your current ones from working.
        </Text>
        {mfaRecoveryCodesRemaining < 3 && (
          <Callout status="warning">
            You&apos;re running low on recovery codes. Get new ones so you can
            still log in if you lose your authenticator app.
          </Callout>
        )}
        <TextField
          label="Current password"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <TextField
          label="Authentication code"
          helpText="Enter a code from your authenticator app, or a recovery code, to make changes."
          autoComplete="one-time-code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
        />
      </Flex>
    </ModalStandard>
  );
}
