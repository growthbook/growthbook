import { Box, Flex } from "@radix-ui/themes";
import DatePicker from "@/components/DatePicker";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import ScheduleRow from "@/components/Schedule/ScheduleRow";
import HelperText from "@/ui/HelperText";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import { EndMode, isDataDrivenEnd, ScheduleEnd } from "./scheduleForm";

// Manually is the default and stays last: the options that plan an end come
// first.
const END_OPTIONS: { value: EndMode; label: string }[] = [
  { value: "after", label: "After a number of days" },
  { value: "on-date", label: "On a specific date" },
  { value: "sample-size", label: "After a sample size" },
  { value: "powered", label: "When fully powered" },
  { value: "manual", label: "Manually" },
];

// Whole numbers from 1; anything else leaves the field empty.
const parseCount = (value: string) => {
  const n = Math.floor(parseFloat(value));
  return Number.isFinite(n) && n >= 1 ? n : null;
};

function CountField({
  value,
  onChange,
  width,
  label,
}: {
  value: number | null;
  onChange: (value: number | null) => void;
  width: number;
  label: string;
}) {
  return (
    <Field
      type="number"
      min="1"
      step="1"
      aria-label={label}
      value={value ?? ""}
      onFocus={(e) => e.target.select()}
      onChange={(e) => onChange(parseCount(e.target.value))}
      style={{ width }}
    />
  );
}

function RunTimeRow({
  label,
  labelWidth,
  days,
  onChange,
  help,
  note,
}: {
  label: string;
  labelWidth: number;
  days: number | null;
  onChange: (days: number | null) => void;
  help: (days: number) => string;
  note?: string;
}) {
  return (
    <ScheduleRow label={label} labelColor="text-high" labelWidth={labelWidth}>
      <CountField value={days} onChange={onChange} width={78} label={label} />
      <Text color="text-mid">days</Text>
      {note ? (
        <HelperText status="info" size="sm">
          {note}
        </HelperText>
      ) : days !== null ? (
        <Text color="text-mid" size="sm">
          {help(days)}
        </Text>
      ) : null}
    </ScheduleRow>
  );
}

export default function ScheduleEndFields({
  end,
  updateEnd,
  changeMode,
  stopAt,
  setStopAt,
  startAt,
  now,
  labelWidth,
  dateFieldWidth,
  notes,
  identifierType,
  offerSampleSize,
  offerPowered,
  poweredDisabledReason,
}: {
  end: ScheduleEnd;
  updateEnd: (changes: Partial<ScheduleEnd>) => void;
  changeMode: (mode: EndMode) => void;
  stopAt: string;
  setStopAt: (stopAt: string) => void;
  startAt: string;
  now: Date;
  labelWidth: number;
  dateFieldWidth: number;
  // How the fields compare with the power analysis; informational.
  notes: { end?: string; max?: string };
  // What a sample size counts, e.g. "anonymous_id"; null when unknown.
  identifierType: string | null;
  offerSampleSize: boolean;
  offerPowered: boolean;
  poweredDisabledReason: string | null;
}) {
  const options = END_OPTIONS.filter(
    (o) =>
      (o.value !== "sample-size" || offerSampleSize) &&
      (o.value !== "powered" || offerPowered),
  );

  return (
    <>
      <ScheduleRow
        label="End"
        labelColor="text-high"
        labelWidth={labelWidth}
        footer={
          notes.end ? (
            <HelperText status="info" size="sm">
              {notes.end}
            </HelperText>
          ) : null
        }
      >
        <SelectField
          label=""
          value={end.mode}
          sort={false}
          options={options}
          isOptionDisabled={(o) =>
            "value" in o && o.value === "powered" && !!poweredDisabledReason
          }
          containerStyles={{
            option: (base) => ({ ...base, opacity: 1 }),
          }}
          formatOptionLabel={(o) =>
            o.value === "powered" && poweredDisabledReason ? (
              <Tooltip content={poweredDisabledReason}>
                <Box>
                  <Text color="text-disabled">{o.label}</Text>
                </Box>
              </Tooltip>
            ) : (
              <>{o.label}</>
            )
          }
          onChange={(v) => changeMode(v as EndMode)}
          containerStyle={{ width: 220 }}
        />
        {end.mode === "on-date" && (
          <DatePicker
            label=""
            placeholder="Choose a date..."
            date={stopAt || undefined}
            setDate={(d) => setStopAt(d ? d.toISOString() : "")}
            precision="datetime"
            timeZone="local"
            inputWidth={dateFieldWidth}
            scheduleStartDate={startAt || undefined}
            disableBefore={startAt ? new Date(startAt) : now}
          />
        )}
        {end.mode === "after" && (
          <Flex align="center" gap="3">
            <CountField
              value={end.after.value}
              onChange={(value) =>
                updateEnd({ after: { ...end.after, value } })
              }
              width={78}
              label={`Number of ${end.after.unit}`}
            />
            {/* Offered only to a schedule already set in hours. */}
            {end.after.unit === "hours" ? (
              <SelectField
                label=""
                value={end.after.unit}
                sort={false}
                options={[
                  { value: "hours", label: "hours" },
                  { value: "days", label: "days" },
                ]}
                onChange={(v) =>
                  updateEnd({
                    after: { ...end.after, unit: v as "days" | "hours" },
                  })
                }
                containerStyle={{ width: 110 }}
              />
            ) : (
              <Text color="text-mid">days</Text>
            )}
          </Flex>
        )}
        {end.mode === "sample-size" && (
          <Flex align="center" gap="3">
            <CountField
              value={end.sampleSize}
              onChange={(sampleSize) => updateEnd({ sampleSize })}
              width={120}
              label="Sample size"
            />
            <Text color="text-mid">
              {identifierType ? <Text mono>{identifierType}</Text> : "units"}
            </Text>
          </Flex>
        )}
        {end.mode === "powered" && (
          <Text color="text-mid" size="sm">
            Uses live data. May end sooner or later than estimated.
          </Text>
        )}
      </ScheduleRow>

      {isDataDrivenEnd(end.mode) && (
        <>
          <RunTimeRow
            label="Min run time"
            labelWidth={labelWidth}
            days={end.minDays}
            onChange={(minDays) => updateEnd({ minDays })}
            help={(days) =>
              `If reached sooner, the end date is still day ${days}.`
            }
          />
          <RunTimeRow
            label="Max run time"
            labelWidth={labelWidth}
            days={end.maxDays}
            onChange={(maxDays) => updateEnd({ maxDays })}
            help={(days) =>
              `If not reached by day ${days}, that becomes the end date.`
            }
            note={notes.max}
          />
        </>
      )}
    </>
  );
}
