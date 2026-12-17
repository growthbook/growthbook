import { type ReactNode, useState } from "react";
import { Flex } from "@radix-ui/themes";
import { PiCaretDown } from "react-icons/pi";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import styles from "./NotificationInbox.module.scss";

export function GroupHeader({
  title,
  action,
}: {
  title: string;
  action?: ReactNode;
}) {
  return (
    <Flex align="center" justify="between" gap="3" px="4" pt="3" pb="2">
      <Heading as="h2" size="sm" weight="semibold">
        {title}
      </Heading>
      {action}
    </Flex>
  );
}

export function EmptyList({ children }: { children: ReactNode }) {
  return (
    <Flex direction="column" align="center" gap="1" px="4" py="5">
      {children}
    </Flex>
  );
}

export function LoadMore({
  label,
  load,
}: {
  label: string;
  load: () => void | Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className={styles.footRow}>
      <Link
        size="sm"
        underline="none"
        className={styles.open}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await load();
          } catch (e) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <Flex as="span" align="center" gap="1">
          {label}
          <PiCaretDown aria-hidden />
        </Flex>
      </Link>
      {error && (
        <Text size="sm" color="text-mid">
          {error}
        </Text>
      )}
    </div>
  );
}
