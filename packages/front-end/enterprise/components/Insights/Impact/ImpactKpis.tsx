import { ReactNode } from "react";
import { Flex, Grid } from "@radix-ui/themes";
import { PiCaretDownFill, PiCaretUpFill } from "react-icons/pi";
import Frame from "@/ui/Frame";
import LabelWithHelp from "@/ui/LabelWithHelp";
import Text from "@/ui/Text";
import { ImpactSummary } from "./impactData";
import styles from "./Impact.module.scss";

function KpiCard({
  label,
  help,
  dot,
  value,
  detail,
}: {
  label: string;
  help: string;
  dot?: string;
  value: string | null;
  detail: ReactNode;
}) {
  return (
    <Frame mb="0" px="4" py="3">
      <Flex align="center" gap="2" mb="1">
        {dot && <span className={styles.dot} style={{ background: dot }} />}
        <Text size="sm" weight="medium" color="text-mid">
          <LabelWithHelp label={label} help={help} />
        </Text>
      </Flex>
      <Text as="div" size="xl" weight="semibold" color="text-high">
        {value ?? "–"}
        {value !== null && (
          <Text size="sm" weight="regular" color="text-mid">
            /yr
          </Text>
        )}
      </Text>
      <Text as="div" size="sm" color="text-low">
        {detail}
      </Text>
    </Frame>
  );
}

function plural(n: number, word: string) {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export default function ImpactKpis({
  summary,
  previous,
  previousLabel,
  debias,
  debiased,
  format,
}: {
  summary: ImpactSummary;
  previous: ImpactSummary | null;
  previousLabel: string;
  debias: boolean;
  debiased: boolean;
  format: (annual: number) => string;
}) {
  const estimate = debiased ? " De-biased to correct for winner's curse." : "";
  const change =
    previous && previous.total !== 0
      ? (summary.total - previous.total) / Math.abs(previous.total)
      : null;
  return (
    <Grid columns={{ initial: "2", md: "4" }} gap="3" mb="4">
      <KpiCard
        label="Won"
        help={`The annualized scaled impact of each won experiment's shipped variation, added up.${estimate}`}
        dot="var(--green-9)"
        value={format(summary.won)}
        detail={plural(summary.wonCount, "experiment")}
      />
      <KpiCard
        label="Avoided loss"
        help={`The annualized scaled impact each lost experiment would have had, avoided by rolling back its worst variation.${estimate}`}
        dot="var(--red-9)"
        value={format(summary.avoidedLoss)}
        detail={`${plural(summary.lostCount, "rolled-back experiment")}`}
      />
      <KpiCard
        label="Total program value"
        help="Won plus avoided loss."
        value={format(summary.total)}
        detail={
          change === null ? (
            "No value in the previous period"
          ) : (
            <>
              <Text weight="semibold">
                <span
                  style={{
                    color: change >= 0 ? "var(--green-11)" : "var(--red-11)",
                  }}
                >
                  {change >= 0 ? (
                    <PiCaretUpFill aria-hidden />
                  ) : (
                    <PiCaretDownFill aria-hidden />
                  )}{" "}
                  {change >= 0 ? "+" : "−"}
                  {Math.abs(change * 100).toFixed(0)}%
                </span>
              </Text>{" "}
              {previousLabel}
            </>
          )
        }
      />
      <KpiCard
        label="Median impact per win"
        help={`The annualized scaled impact of the middle won experiment.${estimate}`}
        value={summary.medianWin === null ? null : format(summary.medianWin)}
        detail={
          debiased
            ? "De-biased estimate"
            : debias
              ? "Raw lift: too few experiments to de-bias"
              : "Raw measured lift"
        }
      />
    </Grid>
  );
}
