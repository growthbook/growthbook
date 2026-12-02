import { Flex } from "@radix-ui/themes";
import { PiArrowElbowLeftDown } from "react-icons/pi";

// Stands in a value's column for an editor shown full width under its row.
export default function EditorBelowMarker() {
  return (
    <Flex align="center" style={{ minHeight: 32, color: "var(--slate-9)" }}>
      <PiArrowElbowLeftDown size={16} aria-hidden />
    </Flex>
  );
}
