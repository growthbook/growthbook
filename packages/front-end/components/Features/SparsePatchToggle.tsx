import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { PiInfo } from "react-icons/pi";
import Switch from "@/ui/Switch";
import Tooltip from "@/ui/Tooltip";
import Text from "@/ui/Text";

export const SPARSE_PATCH_HELP =
  "Sparse values are merged onto the feature's default value as overrides. Merges top-level keys only.";

// The slim bar heading a JSON value's editor: whether the value is a sparse
// patch on the left, as a switch or a plain label, and the editor's views on
// the right.
export function SparsePatchBar({
  status,
  legend = false,
  children,
}: {
  status: ReactNode;
  // A swatch of the highlight, while the editor is marking the patch's lines.
  legend?: boolean;
  children: ReactNode;
}) {
  return (
    <Flex align="center" justify="between" gap="3">
      <Flex align="center" gap="1">
        {legend ? (
          <span
            aria-hidden
            style={{
              flex: "none",
              width: 10,
              height: 10,
              borderRadius: 2,
              background: "var(--amber-a3)",
              boxShadow: "inset 0 0 0 1px var(--amber-a7)",
            }}
          />
        ) : null}
        {status}
      </Flex>
      {children}
    </Flex>
  );
}

// Readonly "Sparse patch (i)" badge — for contexts where sparse is inherited
// from the rule and can't be toggled here (e.g. ramp step editors, fullscreen).
export function SparsePatchIndicator({
  help = SPARSE_PATCH_HELP,
}: {
  help?: ReactNode;
}) {
  return (
    <Flex align="center" gap="1">
      <Text size="sm" weight="medium" color="text-low">
        Sparse patch
      </Text>
      <Tooltip content={help}>
        <span style={{ display: "inline-flex", color: "var(--gray-11)" }}>
          <PiInfo size={14} />
        </span>
      </Tooltip>
    </Flex>
  );
}

// JSON-feature-only control that flags a rule value as a sparse patch.
// Presentational only — callers decide when it's eligible (JSON features).
export default function SparsePatchToggle({
  checked,
  onChange,
  disabled,
  defaultIsObject = true,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  // False when there's nothing to merge onto, which the tooltip then says.
  defaultIsObject?: boolean;
}) {
  return (
    <Flex align="center" gap="1">
      <Switch
        value={checked}
        onChange={onChange}
        disabled={disabled}
        label="Sparse patch"
        size="sm"
      />
      <Tooltip
        content={
          defaultIsObject ? (
            SPARSE_PATCH_HELP
          ) : (
            <Flex direction="column" gap="2">
              <span>{SPARSE_PATCH_HELP}</span>
              <span>
                This feature&apos;s default value is not a standard object, so
                the entire sparse value is served.
              </span>
            </Flex>
          )
        }
      >
        <span style={{ display: "inline-flex", color: "var(--gray-11)" }}>
          <PiInfo size={14} />
        </span>
      </Tooltip>
    </Flex>
  );
}
