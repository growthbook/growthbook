import { ReactNode, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { ApiKeyInterface } from "shared/types/apikey";
import {
  hasActivePreviousKey,
  MaxLifetimeDays,
  previousKeyExpiration,
  ROTATION_GRACE_PRESET_HOURS,
  rotatedExpiration,
} from "shared/api-key-expiration";
import { ago, datetimeWithZone } from "shared/dates";
import CopyableCode from "@/components/Settings/CopyableCode";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import SelectField from "@/components/Forms/SelectField";
import Callout from "@/ui/Callout";
import HelperText from "@/ui/HelperText";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";

// A secret as the server returns it once, on creation or rotation.
export type IssuedApiKey = {
  key: string;
  expiresAt: string | null;
  // Only from a rotation.
  previousKeyExpiresAt?: string | null;
};

const GRACE_LABELS: Record<number, string> = {
  0: "Immediately",
  1: "After 1 hour",
  24: "After 24 hours",
  168: "After 7 days",
};

export function RotateApiKeyModal({
  apiKey,
  maxLifetimeDays,
  onRotate,
  close,
}: {
  apiKey: ApiKeyInterface;
  maxLifetimeDays: MaxLifetimeDays;
  onRotate: (gracePeriodHours: number) => Promise<void>;
  close: () => void;
}) {
  const [gracePeriodHours, setGracePeriodHours] = useState("24");
  const previousEnd = previousKeyExpiration(
    apiKey.expiresAt,
    parseInt(gracePeriodHours),
  );
  const stopsPrevious = hasActivePreviousKey(apiKey);
  const newExpiry = rotatedExpiration(
    apiKey.expiresAt,
    apiKey.keyIssuedAt ?? apiKey.dateCreated,
    maxLifetimeDays,
  );

  return (
    <ModalStandard
      trackingEventModalType="rotate-api-key"
      open
      header={`Rotate ${apiKey.userId ? "Personal Access Token" : "API Key"}`}
      cta="Rotate"
      ctaColor={gracePeriodHours === "0" || stopsPrevious ? "red" : "violet"}
      // Focusing the last used time would open its tooltip over the warning.
      onOpenAutoFocus={(e) => {
        if (!stopsPrevious) return;
        e.preventDefault();
        (e.currentTarget as HTMLElement).focus();
      }}
      close={close}
      submit={() => onRotate(parseInt(gracePeriodHours))}
    >
      <Text as="p" mb="4">
        &quot;{apiKey.description || apiKey.id}&quot; gets a new secret. Its ID
        and permissions stay the same.
      </Text>
      <Flex direction="column" gap="4">
        {stopsPrevious && (
          <Callout status="warning">
            Rotating again immediately stops the previous secret, which
            otherwise works until{" "}
            {datetimeWithZone(apiKey.previousKeyExpiresAt as Date)}.{" "}
            {apiKey.previousKeyLastUsed ? (
              <>
                It was last used{" "}
                <Tooltip content={datetimeWithZone(apiKey.previousKeyLastUsed)}>
                  <span
                    tabIndex={0}
                    aria-label={`Previous secret last used ${datetimeWithZone(apiKey.previousKeyLastUsed)}`}
                  >
                    {ago(apiKey.previousKeyLastUsed)}
                  </span>
                </Tooltip>
                .
              </>
            ) : (
              "It hasn't been used since the last rotation."
            )}
          </Callout>
        )}
        <Flex direction="column">
          <SelectField
            label="Current secret stops"
            legacyLabelFormatting={false}
            size="md"
            sort={false}
            isSearchable={false}
            value={gracePeriodHours}
            onChange={setGracePeriodHours}
            options={ROTATION_GRACE_PRESET_HOURS.map((hours) => ({
              value: String(hours),
              label: GRACE_LABELS[hours],
            }))}
          />
          {previousEnd ? (
            <Text size="sm" color="text-mid" mt="1">
              {datetimeWithZone(previousEnd)}
            </Text>
          ) : (
            <HelperText status="warning" size="sm" mt="1">
              Rejected as soon as you rotate
            </HelperText>
          )}
        </Flex>
        <Detail label="Key expires">
          {newExpiry ? datetimeWithZone(newExpiry) : "Never"}
        </Detail>
      </Flex>
    </ModalStandard>
  );
}

export function IssuedApiKeyModal({
  issued,
  isToken,
  close,
}: {
  issued: IssuedApiKey;
  isToken: boolean;
  close: () => void;
}) {
  const rotated = issued.previousKeyExpiresAt !== undefined;
  const noun = isToken ? "Token" : "Key";
  return (
    <ModalStandard
      trackingEventModalType=""
      open
      header={`${noun} ${rotated ? "Rotated" : "Created"}`}
      close={close}
      closeCta="Done"
      dismissible={false}
      size="lg"
    >
      <Text as="p" mb="2">
        {rotated && "Update your clients to use the new secret. "}
        Save this {noun.toLowerCase()} somewhere safe. You won&apos;t be able to
        see it again later.
      </Text>
      <CopyableCode value={issued.key} framed />
      <Flex direction="column" gap="4" mt="4">
        {rotated && (
          <Detail label="Previous secret stops">
            {issued.previousKeyExpiresAt
              ? datetimeWithZone(issued.previousKeyExpiresAt)
              : "Stopped"}
          </Detail>
        )}
        <Detail label={`${noun} expires`}>
          {issued.expiresAt ? datetimeWithZone(issued.expiresAt) : "Never"}
        </Detail>
      </Flex>
    </ModalStandard>
  );
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Flex direction="column" gap="1">
      <Text size="md" weight="semibold">
        {label}
      </Text>
      <Text color="text-mid">{children}</Text>
    </Flex>
  );
}
