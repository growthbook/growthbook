import clsx from "clsx";
import { Flex } from "@radix-ui/themes";
import { PiCheckBold, PiMinusBold } from "react-icons/pi";
import styles from "./OptionCheck.module.scss";

// The check column of a select menu that keeps chosen rows in the list. A
// control inside the row marked `data-row-control` skips the hover preview.
export default function OptionCheck({
  checked,
  partly = false,
  implied = false,
}: {
  checked: boolean;
  partly?: boolean;
  // Checked because a broader pick covers it, not picked itself.
  implied?: boolean;
}) {
  return (
    <Flex
      flexShrink="0"
      className={clsx(
        styles.check,
        (checked || partly) && styles.checked,
        checked && implied && styles.implied,
      )}
    >
      {partly ? <PiMinusBold /> : <PiCheckBold />}
    </Flex>
  );
}
