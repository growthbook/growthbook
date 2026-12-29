import {
  FaCircleCheck,
  FaCircleExclamation,
  FaCircleHalfStroke,
  FaCircleQuestion,
  FaCircleXmark,
} from "react-icons/fa6";
import {
  PiCheckCircle,
  PiCircleHalf,
  PiQuestion,
  PiWarningCircle,
  PiXCircle,
} from "react-icons/pi";
import { featureStatusColors } from "./featureStatusColors";

const ICONS = {
  on: {
    Icon: FaCircleCheck,
    Light: PiCheckCircle,
    color: featureStatusColors.on,
  },
  off: {
    Icon: FaCircleXmark,
    Light: PiXCircle,
    color: featureStatusColors.offMuted,
  },
  // Half filled: it depends on who the user is.
  varies: {
    Icon: FaCircleHalfStroke,
    Light: PiCircleHalf,
    color: featureStatusColors.warning,
  },
  cycle: {
    Icon: FaCircleExclamation,
    Light: PiWarningCircle,
    color: featureStatusColors.danger,
  },
  unknown: {
    Icon: FaCircleQuestion,
    Light: PiQuestion,
    color: featureStatusColors.offMuted,
  },
};

// A feature's state in an environment.
export default function StateIcon({
  state,
  size,
  color,
  light = false,
}: {
  state: keyof typeof ICONS;
  size?: number;
  // Overrides the state's own color.
  color?: string;
  // Thin outlines, for a row of several.
  light?: boolean;
}) {
  const { Icon, Light, color: own } = ICONS[state];
  const Shown = light ? Light : Icon;
  // An outline icon has more room around it than a solid one.
  return <Shown size={size ?? (light ? 16 : 14)} color={color ?? own} />;
}
