import clsx from "clsx";
import { ForwardedRef, forwardRef } from "react";
import NextLink, { LinkProps as NextLinkProps } from "next/link";
import {
  Link as RadixLink,
  LinkProps as RadixLinkProps,
} from "@radix-ui/themes";
import { radixSize, Size } from "@/ui/sizes";
import styles from "./Link.module.scss";

type RadixProps = Omit<RadixLinkProps, "color" | "href" | "size"> & {
  type?: "submit" | "reset" | "button";
  // "inherit" takes the surrounding text's color, until hovered.
  color?: RadixLinkProps["color"] | "dark" | "inherit";
  size?: Size<"sm" | "md" | "lg" | "xl">;
  // Mirrors the naming of LinkButton's own `external` prop, but actually
  // bakes in `rel="noopener noreferrer"` too — LinkButton's only sets
  // `target`. When true, opens in a new tab with the safe rel attributes;
  // when omitted, behavior is unchanged for existing callers.
  external?: boolean;
  block?: boolean;
};

type NextProps = Omit<
  NextLinkProps,
  "onClick" | "onMouseEnter" | "onTouchStart" | "href" | "passHref"
>;

// Ensure we always have at least `href` or `onClick`
// Also allows both to be present
type ConditionalProps =
  | ({
      href: NextLinkProps["href"];
      disabled?: never;
    } & NextProps)
  | {
      href?: never;
      type?: "submit" | "reset" | "button";
      onClick?: RadixLinkProps["onClick"];
      // A real disabled button: skipped by the keyboard and inert to clicks.
      disabled?: boolean;
    };

type Props = RadixProps & ConditionalProps;

const Link = forwardRef<HTMLAnchorElement, Props>(
  (
    {
      children,
      className,
      color,
      href,
      size,
      type = "button",
      external,
      block,
      disabled,
      ...props
    },
    ref: ForwardedRef<HTMLAnchorElement>,
  ) => {
    const isCustomDarkColor = color === "dark";
    const inheritsColor = color === "inherit";

    let childrenWrapper: JSX.Element | null;
    let radixProps = props;

    if (href === undefined) {
      childrenWrapper = (
        <button type={type} disabled={disabled}>
          {children}
        </button>
      );
    } else {
      const {
        replace,
        as,
        scroll,
        shallow,
        prefetch,
        locale,
        legacyBehavior,
        ...rest
      } = props as NextProps;
      radixProps = external
        ? { ...rest, target: "_blank", rel: "noopener noreferrer" }
        : rest;

      // Next.js observes links for visibility even with prefetch disabled.
      const nativeNewTab =
        props.target === "_blank" &&
        prefetch === false &&
        typeof href === "string" &&
        !as &&
        !locale &&
        !legacyBehavior;
      childrenWrapper = nativeNewTab ? (
        <a href={href}>{children}</a>
      ) : (
        <NextLink
          href={href}
          replace={replace}
          as={as}
          scroll={scroll}
          shallow={shallow}
          prefetch={prefetch}
          locale={locale}
          legacyBehavior={legacyBehavior}
        >
          {children}
        </NextLink>
      );
    }

    return (
      <RadixLink
        ref={ref}
        className={clsx(styles.link, className, {
          [styles.darkLink]: isCustomDarkColor,
          [styles.inheritLink]: inheritsColor,
          [styles.block]: block,
        })}
        color={isCustomDarkColor || inheritsColor ? undefined : color}
        size={size !== undefined ? radixSize(size) : undefined}
        {...radixProps}
        asChild
      >
        {childrenWrapper}
      </RadixLink>
    );
  },
);

Link.displayName = "Link";
export default Link;
