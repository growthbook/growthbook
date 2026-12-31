import { ReactNode } from "react";
import { Flex } from "@radix-ui/themes";
import DatePicker from "@/components/DatePicker";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import ScheduleRow from "@/components/Schedule/ScheduleRow";
import HelperText from "@/ui/HelperText";
import Text from "@/ui/Text";
import { EndMode, isDataDrivenEnd, RunTime, ScheduleEnd } from "./scheduleForm";

const END_OPTIONS: { value: EndMode; label: string }[] = [
  { value: "after", label: "After a number of days" },
  { value: "on-date", label: "On a specific date" },
  { value: "sample-size", label: "After a sample size" },
  { value: "powered", label: "When fully powered" },
  { value: "manual", label: "Manually" },
];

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

// A run time keeps its unit; hours only appear when one was set in hours.
function RunTimeInput({
  runTime,
  onChange,
  label,
}: {
  runTime: RunTime;
  onChange: (runTime: RunTime) => void;
  label: string;
}) {
  return (
    <Flex align="center" gap="3">
      <CountField
        value={runTime.value}
        onChange={(value) => onChange({ ...runTime, value })}
        width={78}
        label={label}
      />
      {runTime.unit === "hours" ? (
        <SelectField
          label=""
          value={runTime.unit}
          sort={false}
          options={[
            { value: "hours", label: "hours" },
            { value: "days", label: "days" },
          ]}
          onChange={(v) => onChange({ ...runTime, unit: v as RunTime["unit"] })}
          containerStyle={{ width: 110 }}
        />
      ) : (
        <Text color="text-mid">days</Text>
      )}
    </Flex>
  );
}

function RunTimeRow({
  label,
  labelWidth,
  runTime,
  onChange,
  help,
  note,
}: {
  label: string;
  labelWidth: number;
  runTime: RunTime;
  onChange: (runTime: RunTime) => void;
  help: (at: string) => string;
  note?: string;
}) {
  return (
    <ScheduleRow label={label} labelColor="text-high" labelWidth={labelWidth}>
      <RunTimeInput runTime={runTime} onChange={onChange} label={label} />
      {note ? (
        <HelperText status="info" size="sm">
          {note}
        </HelperText>
      ) : runTime.value !== null ? (
        <Text color="text-mid" size="sm">
          {help(
            `${runTime.unit === "hours" ? "hour" : "day"} ${runTime.value}`,
          )}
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
  notes: { end?: string; max?: string };
  identifierType: string | null;
  offerSampleSize: boolean;
  offerPowered: boolean;
  poweredDisabledReason: ReactNode;
}) {
  const options = END_OPTIONS.filter(
    (o) =>
      (o.value !== "sample-size" || offerSampleSize) &&
      (o.value !== "powered" || offerPowered),
  );
  const endNote =
    notes.end ??
    (offerPowered && poweredDisabledReason ? (
      <>
        &quot;When fully powered&quot; is unavailable. {poweredDisabledReason}
      </>
    ) : undefined);

  return (
    <>
      <ScheduleRow
        label="End"
        labelColor="text-high"
        labelWidth={labelWidth}
        footer={
          endNote ? (
            <HelperText status="info" size="sm">
              {endNote}
            </HelperText>
          ) : null
        }
      >
        <SelectField
          label=""
          aria-label="End"
          value={end.mode}
          sort={false}
          options={options}
          isOptionDisabled={(o) =>
            "value" in o && o.value === "powered" && !!poweredDisabledReason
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
          <RunTimeInput
            runTime={end.after}
            onChange={(after) => updateEnd({ after })}
            label={`Number of ${end.after.unit}`}
          />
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
            runTime={end.minRuntime}
            onChange={(minRuntime) => updateEnd({ minRuntime })}
            help={(at) => `If reached sooner, the end date is still ${at}.`}
          />
          <RunTimeRow
            label="Max run time"
            labelWidth={labelWidth}
            runTime={end.maxRuntime}
            onChange={(maxRuntime) => updateEnd({ maxRuntime })}
            help={(at) => `If not reached by ${at}, that becomes the end date.`}
            note={notes.max}
          />
        </>
      )}
    </>
  );
}
