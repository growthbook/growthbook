export function scheduleValueToHours(
  value: number,
  unit: "hours" | "days",
): number {
  return unit === "days" ? value * 24 : value;
}
