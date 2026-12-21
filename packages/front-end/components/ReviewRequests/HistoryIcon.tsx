// Phosphor's list bullets, with its counter-clockwise arrow in the corner, on
// Phosphor's 256 grid and stroke weight. The arrow's head is longer than
// Phosphor's so it reads at 20px.
export default function HistoryIcon({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 256 256"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <g fill="currentColor" stroke="none">
        <circle cx="28" cy="14" r="12" />
        <circle cx="28" cy="62" r="12" />
        <circle cx="28" cy="110" r="12" />
      </g>
      <path d="M72 14H216M72 62H216M72 110H112" strokeWidth="16" />
      <g transform="translate(110 110) scale(0.64)" strokeWidth="28">
        <polyline points="88 104 24 104 24 40" />
        <path d="M67.59,192A88,88,0,1,0,65.77,65.77L24,104" />
      </g>
    </svg>
  );
}
