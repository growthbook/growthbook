import { Flex } from "@radix-ui/themes";
import { PiArrowElbowLeftDown } from "react-icons/pi";

export default function EditorBelowMarker() {
  return (
    <Flex align="center" style={{ minHeight: 32, color: "var(--slate-9)" }}>
      <PiArrowElbowLeftDown size={16} aria-hidden />
    </Flex>
  );
}
