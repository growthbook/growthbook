// Fraction digits needed so neighbouring percent ticks get distinct labels.
// d3 tick steps are always 1, 2 or 5 x 10^k, so the step (in percent points)
// rounded to one significant digit tells us the precision required. For
// example a 0.5% step needs 1 digit (-2.5%, -2%), a 1% step needs 0.
export function getPercentTickFractionDigits(
  ticks: number[],
  minDigits = 0,
  maxDigits = 4,
): number {
  if (ticks.length < 2) return minDigits;
  const step = Math.abs(ticks[1] - ticks[0]) * 100;
  if (!Number.isFinite(step) || step <= 0) return minDigits;
  const roundedStep = Number(step.toPrecision(1));
  const digits = Math.max(0, -Math.floor(Math.log10(roundedStep) + 1e-9));
  return Math.min(Math.max(digits, minDigits), maxDigits);
}

const percentFormatters = new Map<number, Intl.NumberFormat>();
export function getPercentFormatter(fractionDigits: number): Intl.NumberFormat {
  let formatter = percentFormatters.get(fractionDigits);
  if (!formatter) {
    formatter = new Intl.NumberFormat(undefined, {
      style: "percent",
      maximumFractionDigits: fractionDigits,
    });
    percentFormatters.set(fractionDigits, formatter);
  }
  return formatter;
}
