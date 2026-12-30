import { ComponentPropsWithoutRef, forwardRef } from "react";
import { Flex, IconButton } from "@radix-ui/themes";
import { PiSlidersHorizontal } from "react-icons/pi";
import StatusDot from "@/components/Experiment/StatusDot";
import { Popover } from "@/ui/Popover";
import Switch from "@/ui/Switch";
import Tooltip from "@/ui/Tooltip";
import styles from "./RuleViewOptions.module.scss";

type RuleViewOption = {
  label: string;
  value: boolean;
  defaultValue: boolean;
  onChange: (value: boolean) => void;
  // Has nothing to act on, so it can't be what changes the view.
  disabled?: boolean;
};

export const ViewOptionsTrigger = forwardRef<
  HTMLButtonElement,
  {
    /** Shows a dot, for options that differ from their defaults. */
    changed?: boolean;
    /** Names what the options change, such as "View options". */
    label: string;
    /** Shows the label on hover. */
    tooltip?: boolean;
  } & ComponentPropsWithoutRef<typeof IconButton>
>(function ViewOptionsTrigger(
  { changed = false, label, tooltip = false, ...props },
  ref,
) {
  const button = (
    <IconButton
      {...props}
      ref={ref}
      type="button"
      variant="ghost"
      color="gray"
      radius="small"
      size="2"
      highContrast
      className={styles.trigger}
      aria-label={changed ? `${label}, changed` : label}
    >
      <PiSlidersHorizontal size={18} />
      {changed ? (
        <StatusDot inline color="var(--indigo-9)" className={styles.dot} />
      ) : null}
    </IconButton>
  );
  return tooltip ? <Tooltip content={label}>{button}</Tooltip> : button;
});

export default function RuleViewOptions({
  options,
}: {
  options: RuleViewOption[];
}) {
  const changed = options.some(
    (o) => !o.disabled && o.value !== o.defaultValue,
  );
  return (
    <Popover
      align="end"
      showArrow={false}
      sideOffset={4}
      aria-label="View options"
      trigger={<ViewOptionsTrigger changed={changed} label="View options" />}
      content={
        <Flex direction="column" gap="3">
          {options.map(({ label, value, onChange, disabled }) => (
            <Switch
              key={label}
              label={label}
              value={value}
              onChange={onChange}
              disabled={disabled}
            />
          ))}
        </Flex>
      }
    />
  );
}
