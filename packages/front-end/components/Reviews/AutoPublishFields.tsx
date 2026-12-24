import { ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { useUser } from "@/services/UserContext";
import Text from "@/ui/Text";
import Checkbox from "@/ui/Checkbox";
import Collapse from "@/ui/Collapse";
import HelperText from "@/ui/HelperText";
import DatePicker from "@/components/DatePicker";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import SelectField from "@/components/Forms/SelectField";
import { AdminCheckbox } from "@/components/Reviews/PublishControls";
import publishStyles from "@/components/Reviews/PublishCard.module.scss";

export type AutoPublishMode = "approve" | "date";
export type AutoPublishLockScope = "draft" | "feature";

type Wording = { label: string; modes: Record<AutoPublishMode, string> };

const STANDING: Wording = {
  label: "Automatically publish",
  modes: { approve: "when approved", date: "on a specific date" },
};

// As part of giving an approval, what follows it.
const APPROVING: Wording = {
  label: "Publish",
  modes: { approve: "after approval", date: "on a specific date" },
};

function InlineSelect<T extends string>({
  value,
  options,
  onChange,
  disabled,
}: {
  value: T;
  options: { label: string; value: T }[];
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <SelectField
      // Out of any popover, whose transform would offset a fixed menu.
      portalMenu
      containerClassName="select-dropdown-underline mb-0"
      value={value}
      disabled={disabled}
      isSearchable={false}
      sort={false}
      containerStyles={{
        control: (s) => ({ ...s, fontSize: 14 }),
        singleValue: (s) => ({ ...s, fontSize: 14 }),
        menu: (s) => ({ ...s, whiteSpace: "nowrap" }),
      }}
      options={options}
      onChange={(v) => onChange(v as T)}
    />
  );
}

// Whether and when the draft publishes on its own, with a date's settings
// under it. Saving is the caller's.
export default function AutoPublishFields({
  approving = false,
  armed,
  setArmed,
  saving,
  mode,
  setMode,
  canChooseMode,
  notes,
  date,
  setDate,
  dateStatus,
  lockEnabled,
  setLockEnabled,
  lockScope,
  setLockScope,
  entityNoun,
  bypass,
  dateError,
}: {
  // Offered with the viewer's own approval.
  approving?: boolean;
  armed: boolean;
  setArmed: (armed: boolean) => void;
  saving?: boolean;
  mode: AutoPublishMode;
  setMode: (mode: AutoPublishMode) => void;
  // With only one mode open, it shows as text.
  canChooseMode: boolean;
  notes?: ReactNode;
  // ISO, or empty until picked.
  date: string;
  setDate: (iso: string) => void;
  // How the saved date stands, right under the picker.
  dateStatus?: string | null;
  lockEnabled: boolean;
  setLockEnabled: (enabled: boolean) => void;
  lockScope: AutoPublishLockScope;
  setLockScope: (scope: AutoPublishLockScope) => void;
  entityNoun: string;
  // An admin's option for the date to publish past the draft's checks.
  bypass?: {
    value: boolean;
    setValue: (bypass: boolean) => void;
    // Without it, the date can't be saved until the draft is up for review.
    waitsOnReview: boolean;
  };
  dateError?: ReactNode;
}) {
  const { hasCommercialFeature } = useUser();
  const { label, modes } = approving ? APPROVING : STANDING;
  const dateOpen = armed && mode === "date";
  return (
    <Box>
      <Flex align="center" gapX="1" wrap="wrap" pl="5">
        <Checkbox
          // Out in the padding, so a wrapped dropdown starts under the label.
          ml="-5"
          label={label}
          weight="regular"
          disabled={saving}
          value={armed}
          setValue={(v) => setArmed(!!v)}
        />
        {canChooseMode ? (
          <InlineSelect
            value={mode}
            disabled={saving}
            options={[
              { label: modes.approve, value: "approve" },
              { label: modes.date, value: "date" },
            ]}
            onChange={setMode}
          />
        ) : (
          <Text size="md">{modes[mode]}</Text>
        )}
      </Flex>
      {notes}
      <Collapse open={dateOpen}>
        <Box
          pt="2"
          ml="4"
          className={dateOpen ? publishStyles.dateForm : undefined}
        >
          {hasCommercialFeature("scheduled-revisions") ? (
            <>
              <DatePicker
                date={date || undefined}
                setDate={(d) => setDate(d ? d.toISOString() : "")}
                precision="datetime"
                timeZone="local"
                disableBefore={new Date().toISOString()}
              />
              {dateStatus && (
                <HelperText status="success" size="sm" mt="2">
                  {dateStatus}
                </HelperText>
              )}
              <Flex align="center" gapX="1" wrap="wrap" pl="5" mt="2">
                <Checkbox
                  ml="-5"
                  label="Lock edits to"
                  weight="regular"
                  value={lockEnabled}
                  setValue={(v) => setLockEnabled(!!v)}
                />
                <InlineSelect
                  value={lockScope}
                  disabled={saving}
                  options={[
                    { label: `this ${entityNoun}`, value: "feature" },
                    { label: "this draft", value: "draft" },
                  ]}
                  onChange={setLockScope}
                />
              </Flex>
              {bypass && (
                <Box mt="2">
                  <AdminCheckbox
                    label="Admin: allow scheduled publish to bypass checks"
                    value={bypass.value}
                    setValue={bypass.setValue}
                  />
                  {bypass.waitsOnReview && !bypass.value && (
                    <HelperText status="info" size="sm" mt="2">
                      Submit this draft for review to schedule it without
                      bypassing checks
                    </HelperText>
                  )}
                </Box>
              )}
            </>
          ) : (
            <PremiumTooltip commercialFeature="scheduled-revisions">
              <Text size="sm" as="div">
                Upgrade to publish on a specific date.
              </Text>
            </PremiumTooltip>
          )}
          {dateError}
        </Box>
      </Collapse>
    </Box>
  );
}
