import { useRouter } from "next/router";
import { ReactElement, useEffect, useState } from "react";
import { Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import Button from "@/ui/Button";
import Modal from "@/ui/Modal";
import ModalForm, { useModalForm } from "@/ui/Modal/ModalForm";
import { focusFirstField } from "@/ui/Modal/Patterns/ModalStandard";
import Field from "@/components/Forms/Field";
import LoadingSpinner from "@/components/LoadingSpinner";
import { getApiHost, usingSSO } from "@/services/env";
import { trackPageView } from "@/services/track";
import { readAuthJson } from "@/services/readAuthJson";
import Callout from "@/ui/Callout";

function SubmitButton() {
  const { loading } = useModalForm();
  return (
    <Button type="submit" loading={loading}>
      Save
    </Button>
  );
}

export default function ResetPasswordPage(): ReactElement {
  const router = useRouter();
  const token = router.query.token;
  const [error, setError] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(true);
  const [success, setSuccess] = useState(false);

  useEffect(() => {
    if (!router.isReady) return;
    if (!token) {
      setError("Missing reset token");
      setLoading(false);
      return;
    }

    // Check if token is valid
    fetch(getApiHost() + "/auth/reset/" + token, { credentials: "include" })
      .then((res) =>
        readAuthJson<{ status: number; message?: string; email?: string }>(res),
      )
      .then((json) => {
        if (json.status > 200) {
          setError(json.message || "Invalid reset token");
          setLoading(false);
          return;
        }

        setEmail(json.email || "");
        setLoading(false);
      })
      .catch(() => {
        setError("An error occurred. Please try again.");
        setLoading(false);
      });
  }, [token, router.isReady]);

  // This page is before the user is part of an org, so need to manually fire a page load event
  useEffect(() => {
    trackPageView("/reset-password");
  }, []);

  if (usingSSO()) {
    return (
      <div className="container">
        <Callout status="error">
          Invalid URL. <Link href="/">Go Back</Link>
        </Callout>
      </div>
    );
  }

  const canSubmit = !success && !error && !loading;

  return (
    <Modal.Root
      open={true}
      onOpenChange={() => {}}
      hasDescription={false}
      onOpenAutoFocus={focusFirstField}
      trackingEventModalType=""
    >
      <ModalForm
        onSubmit={async () => {
          if (!canSubmit) return;
          const res = await fetch(getApiHost() + "/auth/reset/" + token, {
            credentials: "include",
            method: "POST",
            headers: {
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              token,
              password,
            }),
          });
          const json: {
            status: number;
            message?: string;
          } = await readAuthJson(res);
          if (json.status > 200) {
            throw new Error(json.message || "An error occurred");
          }

          setSuccess(true);
        }}
      >
        <Modal.Header>
          <Modal.Title>Reset Password</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {loading ? (
            <LoadingSpinner />
          ) : error ? (
            <Callout
              status="error"
              action={<Link href="/">Back to log in</Link>}
            >
              {error}
            </Callout>
          ) : success ? (
            <Callout status="success">
              Successfully reset password for <strong>{email}</strong>
            </Callout>
          ) : (
            <Flex direction="column" gap="4">
              <Text as="div" color="text-mid">
                Reset password for <strong>{email}</strong>.
              </Text>
              <input type="hidden" name="email" value={email} readOnly />
              <Field
                label="New password"
                type="password"
                autoComplete="new-password"
                minLength={8}
                required
                value={password}
                name="password"
                onChange={(e) => {
                  setPassword(e.target.value);
                }}
                containerStyle={{ marginBottom: 0 }}
              />
            </Flex>
          )}
        </Modal.Body>
        {success && !loading ? (
          <Modal.Footer>
            <Button
              onClick={() => {
                setLoading(true);
                router.push("/");
              }}
            >
              Log in now
            </Button>
          </Modal.Footer>
        ) : canSubmit ? (
          <Modal.Footer>
            <SubmitButton />
          </Modal.Footer>
        ) : null}
      </ModalForm>
    </Modal.Root>
  );
}
ResetPasswordPage.preAuth = true;
