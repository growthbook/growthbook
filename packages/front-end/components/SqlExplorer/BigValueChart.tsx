import { Flex, Heading } from "@radix-ui/themes";
import { type ReactNode } from "react";
import { BigValueFormat } from "shared/validators";
import { useCurrency } from "@/hooks/useCurrency";
import Text from "@/ui/Text";
import { formatCurrency } from "@/services/metrics";

type Props = {
  /** Null shows "No data". */
  value: number | null;
  format?: BigValueFormat;
  formatter?: (value: number) => string;
  label?: string;
  compareSlot?: ReactNode;
  /** Smaller heading for dense layouts (e.g. multi-metric grid). */
  compact?: boolean;
};

function formatValue(value: number, format: BigValueFormat, currency: string) {
  switch (format) {
    case "longNumber":
      return value.toFixed(2);
    case "currency":
      return formatCurrency(value, {
        currency,
        currencyDisplay: "narrowSymbol",
      });
    case "percentage":
      return new Intl.NumberFormat(undefined, { style: "percent" }).format(
        value,
      );
    case "accounting":
      return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency,
        currencySign: "accounting",
        currencyDisplay: "narrowSymbol",
      }).format(value);
    default:
      return value.toFixed(0);
  }
}

export default function BigValueChart({
  value,
  label,
  format,
  formatter,
  compareSlot,
  compact = false,
}: Props) {
  const currency = useCurrency();
  // No data keeps the card's layout, label and comparison; only the number
  // is replaced.
  const displayValue =
    value === null
      ? null
      : formatter
        ? formatter(value)
        : formatValue(value, format ?? "longNumber", currency);

  return (
    <Flex
      align="center"
      justify="center"
      direction="column"
      height="100%"
      width="100%"
      pt="2"
      pb="2"
    >
      {displayValue === null ? (
        <Text size="lg" color="text-low">
          No data
        </Text>
      ) : (
        <Heading as="h1" size={compact ? "7" : "9"}>
          {displayValue}
        </Heading>
      )}
      {label && (
        <Text as="div" size="lg" color="text-mid">
          {label}
        </Text>
      )}
      {compareSlot}
    </Flex>
  );
}
