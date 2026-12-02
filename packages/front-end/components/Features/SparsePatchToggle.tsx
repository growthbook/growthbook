import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import { PiInfo } from "react-icons/pi";
import SegmentedControl from "@/ui/SegmentedControl";
import Switch from "@/ui/Switch";
import Tooltip from "@/ui/Tooltip";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Text from "@/ui/Text";

export const SPARSE_PATCH_HELP =
  "Sparse values are merged onto the Feature Flag's default value as overrides. Merges top-level keys only.";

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
    <Flex align="center" justify="between" gap="3" wrap="wrap">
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

// The two views of a sparse value's editor: the patch itself, or the full
// value it produces.
export function SparseFullControl({
  full,
  setFull,
  blocked,
}: {
  full: boolean;
  setFull: (full: boolean) => void;
  // Why the view can't be switched now. The control stays put and says so.
  blocked?: string;
}) {
  return (
    <Tooltip content={blocked} enabled={!!blocked}>
      <span style={{ display: "inline-flex" }}>
        <SegmentedControl
          aria-label="Keys shown"
          size="sm"
          borderless
          value={full ? "full" : "sparse"}
          setValue={(view) => {
            if (!blocked) setFull(view === "full");
          }}
          options={[
            { value: "sparse", label: "Sparse" },
            { value: "full", label: "Full" },
          ]}
        />
      </span>
    </Tooltip>
  );
}

// Readonly badge, for contexts where sparse is inherited from the rule and
// can't be toggled here (e.g. ramp step editors, fullscreen).
export function SparsePatchIndicator({
  label = "Saved as sparse patch",
  help = SPARSE_PATCH_HELP,
}: {
  label?: string;
  help?: string;
}) {
  return (
    <Text as="div" size="sm" weight="medium" color="text-low">
      <LabelWithHelp label={label} help={help} />
    </Text>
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
        label="Save as sparse patch"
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
                This Feature Flag&apos;s default value is not a standard object,
                so the entire sparse value is served.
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
