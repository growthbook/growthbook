import { ReactElement, ReactNode, useRef, useState } from "react";
import { Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import Field from "@/components/Forms/Field";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import track from "@/services/track";
import { useUser } from "@/services/UserContext";

interface Props {
  open: boolean;
  close: () => void;
  submitCallback?: () => void | Promise<void>;
  header: string | ReactElement;
  cta?: string;
  sentCta?: string;
  prompt?: string | ReactElement;
  followUpEmail?: boolean;
  children?: ReactNode;
  source?: string;
}

export default function FeedbackModal({
  open,
  close,
  submitCallback,
  header,
  cta,
  sentCta,
  prompt,
  followUpEmail = true,
  children = null,
  source = "feedback",
}: Props) {
  const fieldsRef = useRef<HTMLDivElement>(null);
  const [formState, setFormState] = useState<"initial" | "submitted">(
    "initial",
  );
  const ctaEnabled = formState === "initial";
  const { email } = useUser();

  const flush = { marginBottom: 0 };

  return (
    <ModalStandard
      trackingEventModalType=""
      open={open}
      header={header}
      cta={ctaEnabled ? cta : (sentCta ?? cta)}
      closeCta="Close"
      close={close}
      submit={() => {
        const form = fieldsRef.current?.closest("form");
        if (form) {
          const data = Object.fromEntries(new FormData(form).entries());
          track("feedback", { source, ...data });
          setFormState("submitted");
          submitCallback?.();
        }
        throw new StopSubmit();
      }}
      ctaEnabled={ctaEnabled}
    >
      {formState === "initial" ? (
        <Flex direction="column" gap="4" ref={fieldsRef}>
          {prompt ? (
            <Field
              label={prompt}
              required
              textarea
              minRows={3}
              name="feedback"
              containerStyle={flush}
            />
          ) : null}
          {followUpEmail ? (
            <Field
              label="Email (optional)"
              helpText="We may reach out to you with follow up questions. (We promise not to spam you)"
              name="email"
              type="email"
              defaultValue={email}
              containerStyle={flush}
            />
          ) : null}
          {children}
        </Flex>
      ) : (
        <Text as="p" align="center">
          Thank you for your feedback!
        </Text>
      )}
    </ModalStandard>
  );
}
