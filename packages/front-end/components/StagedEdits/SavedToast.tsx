import { useEffect } from "react";
import { Flex, VisuallyHidden } from "@radix-ui/themes";
import { PiCheckBold } from "react-icons/pi";
import Text from "@/ui/Text";
import styles from "./SavedToast.module.scss";

const TOAST_MS = 3000;

export default function SavedToast({
  message,
  covered,
  onDone,
}: {
  // Null until something is saved.
  message: string | null;
  // The save bar is back in its place.
  covered: boolean;
  onDone: () => void;
}) {
  useEffect(() => {
    if (!message) return;
    const timer = setTimeout(onDone, TOAST_MS);
    return () => clearTimeout(timer);
  }, [message, onDone]);

  return (
    <>
      {/* Stays mounted so screen readers announce the text when it changes. */}
      <VisuallyHidden role="status">{message}</VisuallyHidden>
      {message && !covered && (
        <Flex className={styles.slot} justify="center" aria-hidden>
          <Flex className={styles.toast} align="center" gap="3">
            <PiCheckBold className={styles.icon} />
            <Text weight="medium">{message}</Text>
          </Flex>
        </Flex>
      )}
    </>
  );
}
