import { Box, Flex, TextField as RadixTextField } from "@radix-ui/themes";
import { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import { forwardRef, ReactNode, Ref, useId } from "react";
import clsx from "clsx";
import TextareaAutosize, {
  TextareaAutosizeProps,
} from "react-textarea-autosize";
import { radixSize, Size } from "@/ui/sizes";
import HelperText from "./HelperText";
import Text, { TextSizes, TextWeights } from "./Text";
import styles from "./TextField.module.scss";

export type TextFieldSize = Size<"sm" | "md" | "lg">;

/** Supported native input `type` values (passed through to the underlying `<input>`). */
export type TextFieldType =
  | "date"
  | "datetime-local"
  | "email"
  | "hidden"
  | "month"
  | "number"
  | "password"
  | "search"
  | "tel"
  | "text"
  | "time"
  | "url"
  | "week";

export type TextFieldProps = {
  label?: ReactNode;
  labelSize?: TextSizes;
  labelWeight?: TextWeights;
  /** Visual required indicator on the label. Does not set `required`; pass `required` for HTML validation. */
  markRequired?: boolean;
  error?: string;
  errorLevel?: "error" | "warning";
  /** Error outline and `aria-invalid` without a message, for a message shown elsewhere. */
  invalid?: boolean;
  helpText?: ReactNode;
  size?: TextFieldSize;
  variant?: "classic" | "surface" | "soft";
  prepend?: ReactNode;
  append?: ReactNode;
  containerClassName?: string;
  inputClassName?: string;
  /** Aligns the typed value, e.g. "end" for numbers in a column. */
  align?: "start" | "end";
  type?: TextFieldType;
  /** Hides the browser's picker button on date and time inputs (Chromium and Safari). */
  hideNativePicker?: boolean;
  multiline?: boolean;
} & Omit<
  React.ComponentPropsWithoutRef<typeof RadixTextField.Root>,
  "size" | "type"
> &
  MarginProps;

export const TextField = forwardRef<
  HTMLInputElement | HTMLTextAreaElement,
  TextFieldProps
>(function TextField(
  {
    label,
    labelSize,
    labelWeight = "semibold",
    markRequired,
    error,
    errorLevel = "error",
    invalid = false,
    helpText,
    size = "md",
    variant = "surface",
    type = "text",
    hideNativePicker = false,
    prepend,
    append,
    containerClassName,
    inputClassName,
    align = "start",
    multiline = false,
    className,
    id,
    m,
    mx,
    my,
    mt,
    mr,
    mb,
    ml,
    ...inputProps
  },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const errorId = `${inputId}-error`;

  const statusClass =
    error && errorLevel === "warning"
      ? "warning"
      : error || invalid
        ? "error"
        : undefined;
  const ariaProps = {
    "aria-invalid":
      statusClass === "error" || inputProps["aria-invalid"] || undefined,
    "aria-describedby":
      clsx(inputProps["aria-describedby"], error && errorId) || undefined,
  };

  return (
    <Flex
      direction="column"
      className={clsx(`gb-text-field--${size}`, containerClassName)}
      m={m}
      mx={mx}
      my={my}
      mt={mt}
      mr={mr}
      mb={mb}
      ml={ml}
    >
      {typeof label === "string" ? (
        <Text
          as="label"
          htmlFor={inputId}
          size={labelSize ?? "md"}
          weight={labelWeight}
        >
          {label}
          {markRequired ? (
            <span
              style={{ color: "var(--red-11)", marginLeft: "var(--space-1)" }}
            >
              *
            </span>
          ) : null}
        </Text>
      ) : label !== undefined ? (
        label
      ) : null}
      {multiline ? (
        <div
          className={clsx(
            "rt-TextFieldRoot",
            `rt-r-size-${radixSize(size)}`,
            `rt-variant-${variant}`,
            styles.multiline,
            "gb-field-indicator-host",
            className,
            inputClassName,
            statusClass,
          )}
        >
          {prepend ? <div className="rt-TextFieldSlot">{prepend}</div> : null}
          <TextareaAutosize
            {...(inputProps as unknown as TextareaAutosizeProps)}
            {...ariaProps}
            ref={ref as Ref<HTMLTextAreaElement>}
            id={inputId}
            className="rt-reset rt-TextFieldInput"
            minRows={1}
            maxRows={6}
          />
          {append ? (
            <div className="rt-TextFieldSlot" data-side="right">
              {append}
            </div>
          ) : null}
        </div>
      ) : (
        <RadixTextField.Root
          {...inputProps}
          {...ariaProps}
          id={inputId}
          ref={ref as Ref<HTMLInputElement>}
          type={type}
          size={radixSize(size)}
          variant={variant}
          className={clsx(
            "gb-field-indicator-host",
            hideNativePicker && styles.hideNativePicker,
            align === "end" && styles.alignEnd,
            className,
            inputClassName,
            statusClass,
          )}
        >
          {prepend ? (
            <RadixTextField.Slot side="left">{prepend}</RadixTextField.Slot>
          ) : null}
          {append ? (
            <RadixTextField.Slot side="right">{append}</RadixTextField.Slot>
          ) : null}
        </RadixTextField.Root>
      )}
      {error ? (
        <Box id={errorId} mt="1">
          <HelperText status={errorLevel}>{error}</HelperText>
        </Box>
      ) : helpText ? (
        <Text as="div" size="sm" color="text-mid" mt="1">
          {helpText}
        </Text>
      ) : null}
    </Flex>
  );
});

export const TextFieldSlot = RadixTextField.Slot;

export default TextField;
