export type RulePosition =
  | "before-original"
  | "after-original"
  | "after-card"
  | "first"
  | "last";

function NextToOriginalIcon({
  before,
  opacity,
}: {
  before: boolean;
  opacity?: number;
}) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden
      style={{
        flexShrink: 0,
        alignSelf: "center",
        opacity,
        transform: before ? "scaleY(-1)" : undefined,
      }}
    >
      <rect y="1" width="9" height="5" rx="1" fill="var(--gray-a7)" />
      <rect y="9" width="9" height="6" rx="1.5" fill="var(--gray-11)" />
      <path
        d="M11.25 2.5C15.75 5.5 15.75 10 11.25 13.5M11.25 9.75v3.75H15"
        fill="none"
        stroke="var(--gray-11)"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default function RulePositionIcon({
  position,
  dimmed = false,
}: {
  position: RulePosition;
  dimmed?: boolean;
}) {
  const opacity = dimmed ? 0.5 : undefined;
  if (position === "before-original" || position === "after-original") {
    return (
      <NextToOriginalIcon
        before={position === "before-original"}
        opacity={opacity}
      />
    );
  }
  const between = position === "after-card";
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      aria-hidden
      style={{
        flexShrink: 0,
        alignSelf: "center",
        opacity,
        transform: position === "first" ? "scaleY(-1)" : undefined,
      }}
    >
      <rect width="11" height="4" rx="1" fill="var(--gray-a7)" />
      <rect
        y={between ? 12 : 5.25}
        width="11"
        height="4"
        rx="1"
        fill="var(--gray-a7)"
      />
      <rect
        x="4"
        y={between ? 4.5 : 9}
        width="12"
        height="7"
        rx="1.5"
        fill="var(--gray-11)"
      />
    </svg>
  );
}
