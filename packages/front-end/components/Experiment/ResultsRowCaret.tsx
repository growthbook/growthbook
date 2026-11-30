import {
  PiCaretCircleDown,
  PiCaretCircleRight,
  PiCaretDown,
  PiCaretRight,
} from "react-icons/pi";

export default function ResultsRowCaret({
  open,
  redesign,
}: {
  open: boolean;
  redesign?: boolean;
}) {
  if (redesign) {
    return open ? <PiCaretDown size={15} /> : <PiCaretRight size={15} />;
  }
  return open ? (
    <PiCaretCircleDown size={16} />
  ) : (
    <PiCaretCircleRight size={16} />
  );
}
