import {
  FC,
  useCallback,
  useMemo,
  useRef,
  ReactNode,
  useState,
  ComponentProps,
} from "react";
import ReactSelect, {
  components,
  ClearIndicatorProps,
  InputProps,
  FormatOptionLabelMeta,
  StylesConfig,
  DropdownIndicatorProps,
} from "react-select";
import cloneDeep from "lodash/cloneDeep";
import clsx from "clsx";
import { PiXBold, PiArrowSquareOut, PiCaretDown } from "react-icons/pi";
import CreatableSelect from "react-select/creatable";
import VirtualizedMenuList from "@/components/Forms/VirtualizedMenuList";
import WindowBoundMenu from "@/components/Forms/WindowBoundMenu";
import Text, { TextSizes, TextWeights } from "@/ui/Text";
import { Size } from "@/ui/sizes";
import { RadixTheme } from "@/services/RadixTheme";
import HelperText from "@/ui/HelperText";
import Tooltip from "@/ui/Tooltip";
import Link from "@/ui/Link";
import { usePatternHint } from "@/hooks/usePatternHint";
import Field, { FieldProps } from "./Field";

export const RadixThemeMenuPortal = (
  props: ComponentProps<typeof components.MenuPortal>,
) => (
  <RadixTheme>
    <components.MenuPortal {...props} />
  </RadixTheme>
);

export type SingleValue = {
  label: string;
  value: string;
  tooltip?: ReactNode;
  isDisabled?: boolean;
};
export type GroupedValue = { label: string; options: SingleValue[] };
export type Option = SingleValue | GroupedValue;
export function isSingleValue(option: Option): option is SingleValue {
  return typeof (option as SingleValue).value === "string";
}
export type FormatOptionLabelType = (
  value: SingleValue,
  meta: FormatOptionLabelMeta<SingleValue>,
) => ReactNode;

export type SelectFieldProps = Omit<
  FieldProps,
  | "value"
  | "onChange"
  | "options"
  | "multi"
  | "initialOption"
  | "placeholder"
  | "size"
> & {
  value: string;
  markRequired?: boolean;
  placeholder?: string;
  options: (SingleValue | GroupedValue)[];
  initialOption?: string;
  onChange: (value: string) => void;
  sort?: boolean;
  createable?: boolean;
  // When createable with an empty option list, keep the real creatable select
  // (type to create, commit on Enter/Tab/blur/select) instead of degrading to a
  // plain text input whose onChange fires on every keystroke. Off by default so
  // existing free-text callers keep the plain-input fallback.
  keepCreatableWhenEmpty?: boolean;
  formatCreateLabel?: (value: string) => string;
  formatOptionLabel?: FormatOptionLabelType;
  formatGroupLabel?: (value: GroupedValue) => ReactNode;
  isSearchable?: boolean;
  isClearable?: boolean;
  onPaste?: (e: React.ClipboardEvent<HTMLInputElement>) => void;
  isOptionDisabled?: (_: Option) => boolean;
  noOptionsMessage?: () => ReactNode;
  forceUndefinedValueToNull?: boolean;
  useMultilineLabels?: boolean;
  containerStyles?: StylesConfig<SingleValue, boolean>;
  // Rendered before the dropdown caret; mirrors MultiSelectField's copy button.
  extraIndicator?: ReactNode;
  withRadixThemedPortal?: boolean;
  // Portals the menu to the theme root, out of any scroll box or stacking
  // context. Not in a modal: the menu would open beneath it.
  portalMenu?: boolean;
  legacyLabelFormatting?: boolean;
  labelSize?: TextSizes;
  labelWeight?: TextWeights;
  size?: SelectFieldSize;
  errorLevel?: "error" | "warning";
  /** Names the control when its visible label isn't the `label` prop. */
  "aria-label"?: string;
  /** Tallest the open menu grows before it scrolls, in px (default 300). */
  maxMenuHeight?: number;
  /** Under the field when entered text doesn't match `pattern`. */
  patternMessage?: string;
  /** Joins a button to the select that opens the selected option in a new tab. Not shown for typed-in values. */
  link?: { href: (value: string) => string; label: string };
};

// The shared ladder, plus `legacy` for the un-migrated default.
type SelectFieldSize = Size<"xs" | "sm" | "md" | "lg"> | "legacy";

export function useSelectOptions(
  options: (SingleValue | GroupedValue)[],
  initialOption?: string,
  sort?: boolean,
) {
  return useMemo(() => {
    const m = new Map<string, SingleValue>();
    const clone = cloneDeep(options);
    if (sort) {
      clone.sort((a, b) => {
        return a.label.localeCompare(b.label);
      });
    }
    clone.forEach((o) => {
      if ("options" in o) {
        const suboptions = o.options;
        if (sort) {
          suboptions.sort((a, b) => {
            return a.label.localeCompare(b.label);
          });
        }
        suboptions.forEach((option) => {
          m.set(option.value, option);
        });
      } else {
        m.set(o.value, o);
      }
    });

    if (initialOption) {
      const o = { label: initialOption, value: "" };
      clone.unshift(o);
      m.set("", o);
    }
    return [m, clone] as const;
  }, [options, initialOption]);
}

const Input = (props: InputProps) => {
  // @ts-expect-error will be passed down
  const { onPaste } = props.selectProps;
  return <components.Input onPaste={onPaste} {...props} />;
};

function CustomClearIndicator(props: ClearIndicatorProps<SingleValue, false>) {
  return (
    <components.ClearIndicator {...props}>
      <PiXBold />
    </components.ClearIndicator>
  );
}

export const ReactSelectProps = {
  // See react-select.scss and apply styles with CSS
  styles: {
    multiValue: (styles) => {
      return {
        ...styles,
        backgroundColor: "var(--form-multivalue-background-color)",
        color: "var(--slate-12) !important",
      };
    },
    multiValueLabel: (styles) => {
      return {
        ...styles,
        color: "var(--slate-12)",
      };
    },
    multiValueRemove: (styles) => {
      return {
        ...styles,
        color: "var(--slate-12)",
      };
    },
    control: (styles, { isFocused }) => {
      return {
        ...styles,
        backgroundColor: "var(--surface-background-color)",
        boxShadow: `0px 0px 0px 1px ${
          isFocused ? "var(--violet-8)" : undefined
        }`,
      };
    },
    menu: (styles) => {
      return {
        ...styles,
        backgroundColor: "var(--surface-background-color)",
      };
    },
    placeholder: (styles) => {
      return { ...styles, color: "var(--gray-a10)" };
    },
    // react-select's default z-index of 1 lets page content in its own stacking
    // context paint over the portalled menu and swallow its clicks.
    menuPortal: (styles) => {
      return { ...styles, zIndex: 1000 };
    },
    option: (styles, { isFocused, isDisabled }) => {
      return {
        ...styles,
        ...(isDisabled
          ? {
              opacity: 0.5,
              color: "var(--text-color-muted)",
              cursor: "not-allowed",
            }
          : {
              color: isFocused
                ? "var(--text-hover-color)"
                : "var(--text-color-main)",
              // react-select's JS focus tracking can miss an option that
              // re-renders under the pointer (one with a hover popover).
              "&:hover": {
                backgroundColor: "var(--violet-a3)",
                color: "var(--text-hover-color)",
              },
            }),
      };
    },
    input: (styles, state) => {
      // When focused, constrain the grid columns to prevent unbounded growth
      const isFocused = !!state.selectProps.menuIsOpen;
      return {
        ...styles,
        color: "var(--text-color-main)",
        ...(isFocused && {
          gridTemplateColumns: "0 minmax(2px, 1fr)",
          // Only typed text sizes the column, so opening doesn't widen it
          "& input": { width: "0 !important", minWidth: "100% !important" },
        }),
      };
    },
    singleValue: (styles) => {
      return {
        ...styles,
        color: "var(--text-color-main)",
      };
    },
  },
  menuPosition: "fixed" as const,
  isSearchable: true,
};

const multilineStyles = {
  singleValue: (styles: Record<string, unknown>) => ({
    ...styles,
    color: "var(--text-color-main)",
    whiteSpace: "normal",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    lineHeight: "1.2",
  }),
};

function CustomDropdownIndicator(
  props: DropdownIndicatorProps<SingleValue, false>,
) {
  return (
    <components.DropdownIndicator {...props}>
      <PiCaretDown size={16} />
    </components.DropdownIndicator>
  );
}

function IndicatorsContainerWithExtra(
  props: React.ComponentProps<typeof components.IndicatorsContainer>,
) {
  const selectProps = props.selectProps as unknown as {
    extraIndicator?: ReactNode;
  };
  const extra = selectProps?.extraIndicator;

  if (!extra) {
    return <components.IndicatorsContainer {...props} />;
  }

  return (
    <components.IndicatorsContainer {...props}>
      {extra}
      {props.children}
    </components.IndicatorsContainer>
  );
}

const SelectField: FC<SelectFieldProps> = ({
  value,
  options,
  onChange,
  onBlur,
  initialOption,
  placeholder = "Select...",
  sort = true,
  disabled,
  autoFocus,
  required,
  style,
  className,
  createable = false,
  keepCreatableWhenEmpty = false,
  formatCreateLabel,
  formatOptionLabel,
  formatGroupLabel,
  isSearchable = true,
  isClearable = false,
  onPaste,
  isOptionDisabled,
  noOptionsMessage,
  // An undefined react-select value leaves its previous selection uncontrolled.
  forceUndefinedValueToNull = true,
  useMultilineLabels = false,
  containerStyles = {},
  extraIndicator,
  withRadixThemedPortal = false,
  portalMenu = false,
  legacyLabelFormatting = true,
  labelSize,
  labelWeight = "semibold",
  size = "legacy",
  errorLevel = "error",
  "aria-label": ariaLabel,
  maxMenuHeight,
  patternMessage,
  link,
  ...otherProps
}) => {
  const [map, sorted] = useSelectOptions(options, initialOption, sort);
  const patternHint = usePatternHint(otherProps.pattern, patternMessage);
  // The nearest theme root: inside a popover or dialog that's its own layer,
  // so the menu stacks above it rather than under it with the page.
  const [themeRoot, setThemeRoot] = useState<HTMLElement | null>(null);
  const wrapperRef = useCallback(
    (el: HTMLDivElement | null) =>
      setThemeRoot(el?.closest<HTMLElement>(".radix-themes") ?? null),
    [],
  );
  const menuPortalTarget = portalMenu ? themeRoot : null;
  const portalClassNames = portalMenu
    ? { menu: () => "gb-select__menu--field-width" }
    : undefined;
  const selectedOption = map.get(value);
  const selected =
    !selectedOption && value && createable
      ? { label: value, value }
      : selectedOption;

  const [inputValue, setInputValue] = useState("");

  // eslint-disable-next-line
  const fieldProps = otherProps as any;
  const { label, error, outlineStyle } = fieldProps;
  // Suppress Field's native error rendering; we render HelperText ourselves
  delete fieldProps.error;
  delete fieldProps.outlineStyle;
  const outline = outlineStyle ?? (error ? errorLevel : "default");
  if (!legacyLabelFormatting) {
    delete fieldProps.label;
  }

  const selectRef = useRef(null);

  // chain merge React Select styles
  const mergedStyles: StylesConfig<SingleValue, false> = useMemo(() => {
    const baseStyles = {
      ...ReactSelectProps.styles,
      ...(useMultilineLabels ? multilineStyles : {}),
    };

    const merged: StylesConfig<SingleValue, false> = { ...baseStyles };

    // For each key in containerStyles, merge it with the base style function
    Object.keys(containerStyles).forEach((key) => {
      const baseStyleFn = baseStyles[key];
      const containerStyleFn = containerStyles[key];

      if (
        typeof containerStyleFn === "function" &&
        typeof baseStyleFn === "function"
      ) {
        merged[key] = (base, state) => {
          const baseResult = baseStyleFn(base, state);
          const containerResult = containerStyleFn(baseResult, state);
          return containerResult;
        };
      } else if (typeof containerStyleFn === "function") {
        merged[key] = containerStyleFn;
      } else {
        merged[key] = containerStyleFn;
      }
    });

    const sizeMinHeight: Record<SelectFieldSize, number> = {
      xs: 24,
      sm: 28,
      md: 32,
      lg: 40,
      legacy: 36,
    };
    const sizeVPadding: Record<SelectFieldSize, number> = {
      xs: 0,
      sm: 0,
      md: 0,
      lg: 4,
      legacy: 2,
    };
    const prevControl = merged.control;
    merged.control = (base, state) => ({
      ...(prevControl ? prevControl(base, state) : base),
      minHeight: sizeMinHeight[size],
    });
    merged.valueContainer = (base) => ({
      ...base,
      paddingTop: sizeVPadding[size],
      paddingBottom: sizeVPadding[size],
    });

    return merged;
  }, [useMultilineLabels, containerStyles, size]);

  if (!options.length && createable && !keepCreatableWhenEmpty) {
    return (
      <>
        {!legacyLabelFormatting && label !== undefined && (
          <Text as="label" size={labelSize ?? "md"} weight={labelWeight}>
            {label}
          </Text>
        )}
        <Field
          {...fieldProps}
          error={error}
          ref={selectRef}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          disabled={disabled}
          autoFocus={autoFocus}
          required={required}
          className={className}
          onBlur={onBlur}
        />
      </>
    );
  }

  return (
    <Field
      {...fieldProps}
      ref={selectRef}
      render={(id, ref) => {
        return (
          <>
            {!legacyLabelFormatting &&
              label !== undefined &&
              (typeof label === "string" ? (
                <Text
                  as="label"
                  htmlFor={id}
                  size={labelSize ?? "md"}
                  weight={labelWeight}
                >
                  {label}
                </Text>
              ) : (
                label
              ))}
            <div
              ref={wrapperRef}
              style={style}
              className={clsx(
                "gb-select-wrapper position-relative",
                `gb-select-wrapper--${size}`,
                link && selectedOption && "gb-select-wrapper--linked",
                disabled ? "disabled" : "",
                className,
              )}
            >
              {createable ? (
                <CreatableSelect
                  {...ReactSelectProps}
                  styles={mergedStyles}
                  inputId={id}
                  aria-label={ariaLabel}
                  maxMenuHeight={maxMenuHeight}
                  menuPortalTarget={menuPortalTarget}
                  classNames={portalClassNames}
                  ref={ref}
                  className={clsx({
                    error: outline === "error",
                    warning: outline === "warning",
                  })}
                  classNamePrefix="gb-select"
                  isClearable={isClearable}
                  isDisabled={disabled || false}
                  placeholder={placeholder}
                  inputValue={inputValue}
                  options={sorted}
                  formatCreateLabel={formatCreateLabel}
                  isValidNewOption={(value) =>
                    !!value && patternHint.fits(value)
                  }
                  autoFocus={autoFocus}
                  onChange={(selected: { value: string }) => {
                    patternHint.clear();
                    onChange(selected?.value || "");
                    setInputValue("");
                  }}
                  onFocus={() => {
                    if (!selected?.value || !map.has(selected?.value)) {
                      // If this was a custom option, reset the input value so it's editable
                      setInputValue(selected?.value || "");
                    }
                  }}
                  onBlur={(e) => {
                    if (!inputValue) return;
                    if (!patternHint.keep([inputValue]).length) return;
                    onChange(inputValue);
                    onBlur && onBlur(e);
                  }}
                  onInputChange={(val, meta) => {
                    setInputValue(val);
                    if (meta.action === "input-change") patternHint.typed(val);
                  }}
                  onKeyDown={(event) => {
                    if (!inputValue) return;
                    switch (event.key) {
                      case "Enter":
                      case "Tab":
                        // Refused text stays to be fixed
                        if (!patternHint.keep([inputValue]).length) {
                          if (event.key === "Enter") event.preventDefault();
                          return;
                        }
                        onChange(inputValue);
                        setInputValue("");
                        ref.current.blur();
                    }
                  }}
                  onCreateOption={(val) => {
                    onChange(val);
                  }}
                  noOptionsMessage={() => null}
                  value={
                    forceUndefinedValueToNull ? (selected ?? null) : selected
                  }
                  formatOptionLabel={formatOptionLabel}
                  formatGroupLabel={formatGroupLabel}
                  isSearchable={!!isSearchable}
                  onPaste={onPaste}
                  extraIndicator={extraIndicator}
                  components={{
                    Input,
                    DropdownIndicator: CustomDropdownIndicator,
                    IndicatorSeparator: () => null,
                    ClearIndicator: CustomClearIndicator,
                    IndicatorsContainer: IndicatorsContainerWithExtra,
                    Menu: WindowBoundMenu,
                    MenuList: VirtualizedMenuList,
                    ...(withRadixThemedPortal && {
                      MenuPortal: RadixThemeMenuPortal,
                    }),
                  }}
                  isOptionDisabled={isOptionDisabled}
                />
              ) : (
                <ReactSelect
                  {...ReactSelectProps}
                  styles={mergedStyles}
                  inputId={id}
                  aria-label={ariaLabel}
                  maxMenuHeight={maxMenuHeight}
                  menuPortalTarget={menuPortalTarget}
                  classNames={portalClassNames}
                  ref={ref}
                  className={clsx({
                    error: outline === "error",
                    warning: outline === "warning",
                  })}
                  isClearable={isClearable}
                  classNamePrefix="gb-select"
                  isDisabled={disabled || false}
                  options={sorted}
                  onChange={(selected: { value: string }) => {
                    onChange(selected?.value || "");
                  }}
                  onBlur={onBlur}
                  autoFocus={autoFocus}
                  value={
                    forceUndefinedValueToNull ? (selected ?? null) : selected
                  }
                  placeholder={initialOption ?? placeholder}
                  noOptionsMessage={noOptionsMessage}
                  formatOptionLabel={formatOptionLabel}
                  formatGroupLabel={formatGroupLabel}
                  isSearchable={!!isSearchable}
                  onPaste={onPaste}
                  extraIndicator={extraIndicator}
                  components={{
                    Input,
                    DropdownIndicator: CustomDropdownIndicator,
                    IndicatorSeparator: () => null,
                    ClearIndicator: CustomClearIndicator,
                    IndicatorsContainer: IndicatorsContainerWithExtra,
                    Menu: WindowBoundMenu,
                    MenuList: VirtualizedMenuList,
                    ...(withRadixThemedPortal && {
                      MenuPortal: RadixThemeMenuPortal,
                    }),
                  }}
                  isOptionDisabled={isOptionDisabled}
                />
              )}
              {link && selectedOption && (
                <Tooltip content={link.label}>
                  <Link
                    href={link.href(selectedOption.value)}
                    external
                    underline="none"
                    className="gb-select__link"
                    aria-label={`${link.label}: ${selectedOption.label}`}
                  >
                    <PiArrowSquareOut size={16} />
                  </Link>
                </Tooltip>
              )}
              {required && (
                <input
                  tabIndex={-1}
                  autoComplete="off"
                  style={{
                    opacity: 0,
                    width: "100%",
                    height: 0,
                    position: "absolute",
                    pointerEvents: "none",
                  }}
                  value={selected?.value || ""}
                  onChange={() => {
                    // do nothing
                  }}
                  onFocus={() => {
                    if (ref?.current) {
                      ref.current.focus();
                    }
                  }}
                  required
                />
              )}
            </div>
            {error ? (
              <HelperText status={errorLevel} mt="1">
                {error}
              </HelperText>
            ) : patternHint.hint ? (
              <HelperText status="error" mt="1">
                {patternHint.hint}
              </HelperText>
            ) : null}
          </>
        );
      }}
    />
  );
};

export default SelectField;
