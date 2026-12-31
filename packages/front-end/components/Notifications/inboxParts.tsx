import { type ReactNode, useState } from "react";
import { Flex, IconButton } from "@radix-ui/themes";
import { PiCaretDown } from "react-icons/pi";
import { useAttempt } from "@/hooks/useAttempt";
import Heading from "@/ui/Heading";
import HelperText from "@/ui/HelperText";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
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

export function EmptyGroup({ children }: { children: ReactNode }) {
  return (
    <div className={styles.emptyGroup}>
      <Text color="text-low">{children}</Text>
    </div>
  );
}

export function EmptyList({ children }: { children: ReactNode }) {
  return (
    <Flex direction="column" align="center" gap="1" px="4" py="5">
      {children}
    </Flex>
  );
}

export type RowAction = {
  label: string;
  about: string;
  icon: ReactNode;
  run: () => Promise<void>;
};

export function useBusyAttempt() {
  const { attempt, error } = useAttempt();
  const [busy, setBusy] = useState(false);
  const run = async (task: () => Promise<void> | void) => {
    setBusy(true);
    await attempt(task);
    setBusy(false);
  };
  return { run, busy, error };
}

export function ResolveAll({ run: resolveAll }: { run: () => Promise<void> }) {
  const { run, busy, error } = useBusyAttempt();
  return (
    <Flex align="center" justify="end" gap="2" wrap="wrap">
      {error && (
        <HelperText status="error" size="sm">
          {error}
        </HelperText>
      )}
      <Link size="sm" disabled={busy} onClick={() => run(resolveAll)}>
        Clear all
      </Link>
    </Flex>
  );
}

export function RowActionButton({
  action,
  run,
  busy,
  size,
  className,
}: {
  action: RowAction;
  run: (task: () => Promise<void>) => void;
  busy: boolean;
  size: "1" | "2";
  className?: string;
}) {
  return (
    <Tooltip content={action.label}>
      <IconButton
        type="button"
        variant="ghost"
        color="gray"
        size={size}
        className={className}
        aria-label={`${action.label}: ${action.about}`}
        disabled={busy}
        onClick={() => run(action.run)}
      >
        {action.icon}
      </IconButton>
    </Tooltip>
  );
}

export function LoadMore({
  label,
  load,
}: {
  label: string;
  load: () => void | Promise<void>;
}) {
  const { run, busy, error } = useBusyAttempt();
  return (
    <div className={styles.footRow}>
      <Link
        size="sm"
        underline="none"
        className={styles.open}
        disabled={busy}
        onClick={() => run(load)}
      >
        <Flex as="span" align="center" gap="1">
          {label}
          <PiCaretDown aria-hidden />
        </Flex>
      </Link>
      {error && (
        <HelperText status="error" size="sm">
          {error}
        </HelperText>
      )}
    </div>
  );
}
