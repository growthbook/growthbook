import {
  PiCaretCircleDown,
  PiCaretCircleRight,
  PiCaretDown,
  PiCaretRight,
} from "react-icons/pi";

export default function ResultsRowCaret({
  open,
  redesign,
  size = 15,
}: {
  open: boolean;
  redesign?: boolean;
  size?: number;
}) {
  if (redesign) {
    return open ? <PiCaretDown size={size} /> : <PiCaretRight size={size} />;
  }
  return open ? (
    <PiCaretCircleDown size={16} />
  ) : (
    <PiCaretCircleRight size={16} />
  );
}
