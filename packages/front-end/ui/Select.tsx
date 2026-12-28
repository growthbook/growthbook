import { Select as RadixSelect, Flex } from "@radix-ui/themes";
import { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import { forwardRef, ReactNode, useId } from "react";
import clsx from "clsx";
import { radixSize, Size } from "@/ui/sizes";
import HelperText from "./HelperText";
import styles from "./Select.module.scss";
import Text, { TextSizes, TextWeights } from "./Text";

export type SelectSize = Size<"sm" | "md" | "lg">;

type SelectProps = {
  label?: ReactNode;
  labelSize?: TextSizes;
  labelWeight?: TextWeights;
  defaultValue?: string;
  disabled?: boolean;
  error?: string;
  errorLevel?: "error" | "warning";
  value: string | undefined;
  setValue: (value: string) => void;
  children: React.ReactNode;
  size?: SelectSize;
  placeholder?: string;
  /**
   * What the closed select shows for the chosen value, when that should
   * differ from the option's content in the menu.
   */
  valueLabel?: ReactNode;
  variant?: "classic" | "surface" | "soft" | "ghost";
  autoFocus?: boolean;
  style?: React.CSSProperties;
  triggerClassName?: string;
  align?: "start" | "center" | "end";
  /** Portal container — use to render the dropdown inside a parent portal (e.g. Popover). */
  container?: HTMLElement | null;
  /** The trigger's id, for a label rendered outside the Select. */
  id?: string;
  /** Names the trigger when the control has no visible `label` of its own. */
  "aria-label"?: string;
} & MarginProps;

export const Select = forwardRef<HTMLDivElement, SelectProps>(function Select(
  {
    label,
    labelSize,
    labelWeight = "semibold",
    defaultValue,
    disabled = false,
    error,
    errorLevel = "error",
    children,
    value,
    setValue,
    size = "md",
    placeholder,
    valueLabel,
    variant = "surface",
    autoFocus,
    triggerClassName,
    align = "start",
    container,
    id,
    "aria-label": ariaLabel,
    ...containerProps
  }: SelectProps,
  ref,
) {
  const generatedId = useId();
  const triggerId = id ?? generatedId;
  return (
    <Flex
      direction="column"
      {...containerProps}
      ref={ref}
      className={`gb-select--${size}`}
    >
      {typeof label === "string" ? (
        <Text
          as="label"
          htmlFor={triggerId}
          size={labelSize ?? "md"}
          weight={labelWeight}
        >
          {label}
        </Text>
      ) : label !== undefined ? (
        label
      ) : null}
      <RadixSelect.Root
        defaultValue={defaultValue}
        size={radixSize(size)}
        disabled={disabled}
        value={value}
        // Radix's hidden form <select> reports "" when a value beats its option
        onValueChange={(v) => {
          if (v) setValue(v);
        }}
      >
        <RadixSelect.Trigger
          id={triggerId}
          autoFocus={autoFocus}
          aria-label={ariaLabel}
          placeholder={placeholder}
          className={clsx(triggerClassName, { error: error })}
          disabled={disabled}
          variant={variant}
        >
          {valueLabel}
        </RadixSelect.Trigger>
        <RadixSelect.Content
          variant="soft"
          position="popper"
          align={align}
          collisionPadding={8}
          className={styles.content}
          container={container ?? undefined}
        >
          {children}
        </RadixSelect.Content>
      </RadixSelect.Root>
      {error && (
        <HelperText status={errorLevel} mt="1">
          {error}
        </HelperText>
      )}
    </Flex>
  );
});

export const SelectItem = forwardRef<
  HTMLDivElement,
  {
    value: string;
    children: string | string[] | ReactNode;
    disabled?: boolean;
    className?: string;
    textValue?: string;
  }
>(function SelectItem(
  { value, children, disabled = false, className, ...props },
  ref,
) {
  return (
    <RadixSelect.Item
      value={value}
      disabled={disabled}
      {...props}
      ref={ref}
      className={clsx("w-full", className)}
    >
      {children}
    </RadixSelect.Item>
  );
});

export const SelectSeparator = forwardRef<HTMLDivElement>(
  function SelectSeparator(props, ref) {
    return <RadixSelect.Separator {...props} ref={ref} />;
  },
);

export const SelectGroup = forwardRef<HTMLDivElement, { children: ReactNode }>(
  function SelectGroup({ children, ...props }, ref) {
    return (
      <RadixSelect.Group {...props} ref={ref}>
        {children}
      </RadixSelect.Group>
    );
  },
);

export const SelectLabel = forwardRef<HTMLDivElement, { children: ReactNode }>(
  function SelectLabel({ children, ...props }, ref) {
    return (
      <RadixSelect.Label {...props} ref={ref}>
        {children}
      </RadixSelect.Label>
    );
  },
);
