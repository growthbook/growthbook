import { Flex, Text, Checkbox as RadixCheckbox } from "@radix-ui/themes";
import { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import clsx from "clsx";
import { forwardRef, ReactElement } from "react";
import HelperText, { getRadixColor } from "@/ui/HelperText";
import Tooltip from "@/components/Tooltip/Tooltip";
import RadixTooltip from "@/ui/Tooltip";
import { radixSize, Size as SharedSize } from "@/ui/sizes";

export type Size = SharedSize<"sm" | "md" | "lg">;

export type Props = {
  label?: string | ReactElement;
  /** Names a checkbox that has no visible label of its own. */
  "aria-label"?: string;
  // Vertical alignment of the box against the label. Defaults to the flex
  // default (stretch); "center" suits single-line labels in toolbars/banners.
  align?: "start" | "center";
  labelSize?: SharedSize<"sm" | "md" | "lg">;
  id?: string;
  disabled?: boolean;
  disabledMessage?: string;
  /** A state the viewer can't change: out of the tab order, clicks do nothing. */
  readOnly?: boolean;
  value: boolean | "indeterminate";
  size?: Size;
  checkboxTooltip?: string;
  error?: string;
  errorLevel?: "error" | "warning";
  description?: string | ReactElement;
  // Size "sm" and color "inherit" match RadioGroup option descriptions.
  descriptionSize?: SharedSize<"sm" | "md" | "lg">;
  descriptionColor?: "text-mid" | "inherit";
  weight?: "bold" | "regular" | "medium";
  setValue: (value: boolean) => void;
  required?: boolean;
  containerClassName?: string;
} & MarginProps;

export default forwardRef<HTMLLabelElement, Props>(function Checkbox(
  {
    label,
    "aria-label": ariaLabel,
    align,
    labelSize = "md",
    id,
    disabled,
    disabledMessage,
    readOnly = false,
    value,
    size = "md",
    checkboxTooltip,
    setValue,
    description,
    descriptionSize,
    descriptionColor = "text-mid",
    error,
    errorLevel = "error",
    weight = "bold",
    required,
    containerClassName,
    ...containerProps
  }: Props,
  ref,
) {
  const checkboxColor = error ? getRadixColor(errorLevel) : "violet";

  const checkboxEl = (
    <RadixCheckbox
      checked={value}
      onCheckedChange={readOnly ? undefined : (v) => setValue(!!v)}
      tabIndex={readOnly ? -1 : undefined}
      aria-readonly={readOnly || undefined}
      aria-label={ariaLabel}
      disabled={disabled}
      color={checkboxColor}
      size={radixSize(size)}
      id={id}
      required={required}
    />
  );

  const labelEl = (
    <Text
      ref={ref}
      as="label"
      size={radixSize(labelSize)}
      mb="0"
      className={clsx(
        "rt-CheckboxItem",
        {
          "rt-TextDisabled": disabled,
          disabled: disabled,
        },
        containerClassName,
      )}
      {...containerProps}
    >
      <Flex gap="2" align={align}>
        {checkboxTooltip && !disabled ? (
          <RadixTooltip content={checkboxTooltip} side="top" maxWidth="240px">
            {checkboxEl}
          </RadixTooltip>
        ) : (
          checkboxEl
        )}
        {/* Its baseline is the label's first line, not the box's bottom edge,
            so a label beside it lines up. Centred labels keep their place. */}
        <Flex
          direction="column"
          gap="1"
          style={align === "center" ? undefined : { alignSelf: "baseline" }}
        >
          <Text weight={weight}>{label}</Text>
          {description && (
            <Text
              weight="regular"
              size={descriptionSize && radixSize(descriptionSize)}
              style={{
                color:
                  descriptionColor === "inherit"
                    ? undefined
                    : "var(--color-text-mid)",
              }}
            >
              {description}
            </Text>
          )}
          {error && <HelperText status={errorLevel}>{error}</HelperText>}
        </Flex>
      </Flex>
    </Text>
  );

  if (disabled && disabledMessage) {
    return (
      <Tooltip
        body={disabledMessage}
        popperStyle={{ wordBreak: "normal" }}
        tipMinWidth="140px"
        // Without this the label sits on a text line and the row grows 3px.
        style={{ display: "inline-flex" }}
      >
        {labelEl}
      </Tooltip>
    );
  }

  return labelEl;
});
