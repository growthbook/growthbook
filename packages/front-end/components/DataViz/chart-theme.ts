export const CHART_COLORS = [
  "#8b5cf6",
  "#3b82f6",
  "#06b6d4",
  "#22c55e",
  "#eab308",
  "#f97316",
  "#ef4444",
  "#ec4899",
  "#6b7280",
];

// A pinned copy of the ECharts 6.1 default palette, which SQL Explorer charts
// have always used. Kept so saved SQL Explorer charts keep their colors, so it
// intentionally does not follow later ECharts upgrades. Switching SQL Explorer
// to CHART_COLORS would recolor every saved chart.
export const SQL_EXPLORER_COLORS = [
  "#5070dd",
  "#b6d634",
  "#505372",
  "#ff994d",
  "#0ca8df",
  "#ffd10a",
  "#fb628b",
  "#785db0",
  "#3fbe95",
];

// Semantic colors for experiment results, as Radix tokens so they follow the
// theme. ECharts draws on canvas, so resolve them with cssColorToHex first.
export const EXPERIMENT_RESULT_COLORS = {
  won: "var(--green-9)",
  lost: "var(--red-9)",
  inconclusive: "var(--gray-9)",
  dnf: "var(--orange-9)",
} as const;

export const COMPARISON_SERIES_COLORS = [
  "#d97706",
  "#a8a29e",
  "#fbbf24",
  "#9ca3af",
  "#78716c",
];

// Keyed by the resolved color, so a theme switch (which changes what a
// CSS variable resolves to) misses the cache and gets the new hex.
const hexCache = new Map<string, string>();

/**
 * Normalize any CSS color — including one that uses `var(--…)`, such as a
 * `color-mix()` — to `#rrggbb`, or to `rgba()` when it's translucent.
 *
 * ECharts renders to canvas, so it can't resolve CSS variables, and the Radix
 * scales resolve to `color(display-p3 …)` on wide-gamut displays, which
 * zrender fails to parse (blanking bars on hover/legend emphasis). Painting
 * onto a 1×1 sRGB canvas and reading the pixel back converts anything the
 * browser understands into a form zrender handles.
 */
export function cssColorToHex(color: string): string {
  if (typeof document === "undefined") return color;
  // Read from the Radix root: it remaps scales like --gray-* (to mauve), and
  // <html> doesn't see that.
  const root =
    document.querySelector(".radix-themes") ?? document.documentElement;
  // Substituted in place rather than read off a probe element, which would
  // force a style recalculation of the whole page for every color.
  const rootStyle = getComputedStyle(root);
  const resolved = color.replace(/var\((--[\w-]+)\)/g, (...match: string[]) =>
    rootStyle.getPropertyValue(match[1]).trim(),
  );
  const cached = hexCache.get(resolved);
  if (cached !== undefined) return cached;
  const ctx = document.createElement("canvas").getContext("2d");
  if (!resolved || !ctx) return color;
  ctx.fillStyle = resolved;
  ctx.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
  const hex =
    a < 255
      ? `rgba(${r}, ${g}, ${b}, ${+(a / 255).toFixed(2)})`
      : `#${[r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("")}`;
  hexCache.set(resolved, hex);
  return hex;
}

// About 20% gray mixed in, so the series read calmer than the raw scale.
const mute = (color: string) =>
  `color-mix(in oklch, ${color} 80%, var(--gray-9))`;

/**
 * Feature usage charts' colors, from the feature page redesign: muted Radix
 * colors for values, blue for true, gray for false and the default value, and
 * translucent violet for Other. CSS colors, so resolve them with
 * cssColorToHex for ECharts.
 */
export const FEATURE_USAGE_COLORS = {
  categorical: [
    "var(--blue-7)",
    "var(--green-9)",
    "var(--amber-9)",
    "var(--violet-9)",
    "var(--crimson-9)",
    "var(--cyan-9)",
    "var(--lime-10)",
    "var(--orange-9)",
  ].map(mute),
  true: mute("rgb(32, 164, 240)"),
  false: "rgb(170, 170, 170)",
  other: "var(--violet-a8)",
};

export function getChartThemeColors(theme: "light" | "dark") {
  return {
    textColor: theme === "dark" ? "#FFFFFF" : "#1F2D5C",
    tooltipBackgroundColor: theme === "dark" ? "#1c2339" : "#FFFFFF",
    gridLineColor:
      theme === "dark" ? "rgba(255, 255, 255, 0.08)" : "rgba(0, 0, 0, 0.06)",
  };
}
