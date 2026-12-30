import { useContext } from "react";
import { Flex, Grid } from "@radix-ui/themes";
import { date } from "shared/dates";
import DatePicker from "@/components/DatePicker";
import Text from "@/ui/Text";
import { FiltersLaidOut, LaidOutFilter } from "./filtersLaidOut";

type DateRange = {
  startDate: Date | undefined;
  endDate: Date | undefined;
  setStartDate: (date: Date | undefined) => void;
  setEndDate: (date: Date | undefined) => void;
};

// From and To, beside a list's search box or in its phone filter sheet.
export default function DateRangeFilter({
  startDate,
  endDate,
  setStartDate,
  setEndDate,
}: DateRange) {
  const laidOut = useContext(FiltersLaidOut);
  const from = (
    <DatePicker
      date={startDate}
      setDate={setStartDate}
      scheduleEndDate={endDate}
      precision="date"
      containerClassName=""
      label={laidOut ? "From" : undefined}
    />
  );
  const to = (
    <DatePicker
      date={endDate}
      setDate={setEndDate}
      scheduleStartDate={startDate}
      precision="date"
      containerClassName=""
      label={laidOut ? "To" : undefined}
    />
  );
  if (laidOut) {
    return (
      <LaidOutFilter
        label="Date range"
        chosen={
          startDate && endDate
            ? `${date(startDate)} – ${date(endDate)}`
            : startDate
              ? `From ${date(startDate)}`
              : endDate
                ? `Until ${date(endDate)}`
                : ""
        }
      >
        <Grid columns="2" gapX="4">
          {from}
          {to}
        </Grid>
      </LaidOutFilter>
    );
  }
  return (
    <Flex align="center" gap="4" style={{ fontSize: "0.8rem" }}>
      <Flex align="center">
        <Text as="label" mr="2" mb="0">
          From
        </Text>
        {from}
      </Flex>
      <Flex align="center">
        <Text as="label" mr="2" mb="0">
          To
        </Text>
        {to}
      </Flex>
    </Flex>
  );
}
