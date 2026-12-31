import { Button as RadixButton, ButtonProps, Text } from "@radix-ui/themes";
import {
  CSSProperties,
  ForwardedRef,
  forwardRef,
  ReactNode,
  useState,
} from "react";
import { MarginProps } from "@radix-ui/themes/dist/esm/props/margin.props.js";
import clsx from "clsx";
import { radixSize, Size as SharedSize } from "@/ui/sizes";
import styles from "./Button.module.scss";

// "inherit" drops the forced accent color so the button inherits the
// surrounding Radix accent context (e.g. a Callout's status color).
export type Color = "violet" | "red" | "green" | "gray" | "inherit";
export type Variant = "solid" | "soft" | "outline" | "ghost";
export type Size = SharedSize<"xs" | "sm" | "md" | "lg" | "xl">;

export type Props = {
  onClick?:
    | ((e?: React.MouseEvent<HTMLButtonElement>) => Promise<void>)
    | (() => void);
  color?: Color;
  variant?: Variant;
  size?: Size;
  disabled?: boolean;
  loading?: boolean;
  setError?: (error: string | null) => void;
  icon?: ReactNode;
  iconPosition?: "left" | "right";
  stopPropagation?: boolean;
  preventDefault?: boolean;
  children: string | string[] | ReactNode;
  style?: CSSProperties;
  tabIndex?: number;
  /** Lets a long label break onto more lines instead of overflowing. */
  wrap?: boolean;
  /** Cuts a long label short with an ellipsis instead of overflowing. */
  truncate?: boolean;
  /** Solid behind its label, for an outline button that floats over content. */
  opaque?: boolean;
  /** Holds the width steady while the label changes, such as Copy to Copied. */
  minWidth?: number;
} & MarginProps &
  Pick<
    ButtonProps,
    | "title"
    | "type"
    | "aria-label"
    | "aria-disabled"
    | "aria-pressed"
    | "aria-expanded"
    | "className"
  >;

const Button = forwardRef<HTMLButtonElement, Props>(
  (
    {
      onClick,
      color = "violet",
      variant = "solid",
      size = "md",
      disabled,
      loading: _externalLoading,
      setError,
      icon,
      iconPosition = "left",
      stopPropagation,
      preventDefault = true,
      type = "button",
      children,
      wrap = false,
      truncate = false,
      opaque = false,
      minWidth,
      style: callerStyle,
      className,
      ...otherProps
    },
    ref: ForwardedRef<HTMLButtonElement>,
  ) => {
    const [_internalLoading, setLoading] = useState(false);
    const loading = _externalLoading || _internalLoading;
    const style =
      minWidth === undefined ? callerStyle : { minWidth, ...callerStyle };
    const iconNode =
      icon && truncate ? (
        <span style={{ display: "inline-flex", flexShrink: 0 }}>{icon}</span>
      ) : (
        icon
      );

    return (
      <RadixButton
        ref={ref}
        {...otherProps}
        className={clsx(
          size === "xs" && styles.xs,
          opaque && styles.opaque,
          className,
        )}
        style={
          wrap
            ? {
                height: "auto",
                minHeight: "var(--base-button-height)",
                maxWidth: "100%",
                paddingTop: "var(--space-1)",
                paddingBottom: "var(--space-1)",
                ...style,
              }
            : truncate
              ? // Ghost is content-box, so its padding would sit outside the cap.
                // Radix buttons don't shrink, so as a flex item this one is
                // told to, below its text.
                {
                  maxWidth: "100%",
                  minWidth: 0,
                  flexShrink: 1,
                  boxSizing: "border-box",
                  ...style,
                }
              : style
        }
        onClick={
          onClick
            ? async (e) => {
                if (preventDefault) e.preventDefault();
                if (stopPropagation) e.stopPropagation();
                if (loading) return;
                setLoading(true);
                setError?.(null);
                try {
                  await onClick(e);
                } catch (error) {
                  setError?.(error.message);
                }
                setLoading(false);
              }
            : undefined
        }
        color={color === "inherit" ? undefined : color}
        variant={variant}
        size={size === "xs" ? "1" : radixSize(size)}
        disabled={disabled}
        loading={loading}
        type={type}
      >
        {icon && iconPosition === "left" ? iconNode : null}
        <Text
          weight="medium"
          truncate={truncate}
          style={truncate ? { minWidth: 0 } : undefined}
        >
          {children}
        </Text>
        {icon && iconPosition === "right" ? iconNode : null}
      </RadixButton>
    );
  },
);
Button.displayName = "Button";
export default Button;

type WhiteButtonProps = Omit<Props, "color" | "size"> & {
  size?: Exclude<Size, "xs">;
  fullWidth?: boolean;
};
export const WhiteButton = forwardRef<HTMLButtonElement, WhiteButtonProps>(
  function WhiteButton(
    {
      onClick,
      variant = "solid",
      size = "md",
      disabled,
      loading: _externalLoading,
      setError,
      icon,
      iconPosition = "left",
      type = "button",
      children,
      tabIndex,
      fullWidth = true,
      ...otherProps
    }: WhiteButtonProps,
    ref: ForwardedRef<HTMLButtonElement>,
  ) {
    const [_internalLoading, setLoading] = useState(false);
    const loading = _externalLoading || _internalLoading;

    return (
      <RadixButton
        ref={ref}
        {...otherProps}
        onClick={
          onClick
            ? async (e) => {
                e.preventDefault();
                if (loading) return;
                setLoading(true);
                setError?.(null);
                try {
                  await onClick();
                } catch (error) {
                  setError?.(error.message);
                }
                setLoading(false);
              }
            : undefined
        }
        variant={variant}
        size={radixSize(size)}
        disabled={disabled}
        loading={loading}
        type={type}
        style={{
          width: fullWidth ? "100%" : undefined,
          backgroundColor: variant === "outline" ? "" : "var(--white-a12)",
          color:
            variant === "outline" ? "var(--white-a12)" : "var(--black-a12)",
          boxShadow:
            variant === "outline" ? "inset 0 0 0 1px var(--white-a8)" : "",
        }}
        tabIndex={tabIndex}
      >
        {icon && iconPosition === "left" ? icon : null}
        <Text weight="medium">{children}</Text>
        {icon && iconPosition === "right" ? icon : null}
      </RadixButton>
    );
  },
);
