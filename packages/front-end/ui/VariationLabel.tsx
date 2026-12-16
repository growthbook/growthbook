import {
  createContext,
  ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import clsx from "clsx";
import { Box, Flex } from "@radix-ui/themes";
import { Responsive } from "@radix-ui/themes/props";
import { isLayoutDeferred } from "@/hooks/useDeferredLayout";
import { Size } from "@/ui/sizes";
import Text, { TextWeights } from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import VariationNumber from "@/ui/VariationNumber";
import styles from "./VariationLabel.module.scss";

export interface VariationLabelProps {
  number: number;
  name: string;
  size?: Size<"sm" | "md" | "lg">;
  // Defaults to semibold, or medium at size "lg".
  weight?: TextWeights;
  // Constrain the label width; the name truncates (with tooltip) to fit.
  maxWidth?: Responsive<string>;
  // Set when rendered inside an element that already has a tooltip, to avoid nesting.
  disableTooltip?: boolean;
  // A truncated name fades out instead of ending in an ellipsis.
  fadeOverflow?: boolean;
}

// Hide truncated names below this width, but keep shorter names that fully fit.
const MIN_NAME_WIDTH_PX = 24;
// Matches the Flex `gap="1"` between the number and the name.
const FLEX_GAP_PX = 4;

type Fit = "full" | "truncated" | "hidden";
type Label = {
  key: string;
  measure: () => Fit;
  update: (fit: Fit) => void;
};

function createLabelObserver() {
  const labels = new WeakMap<Element, Label>();
  let observer: ResizeObserver | null = null;
  return (root: Element, label: Label) => {
    observer ??= new ResizeObserver((entries) => {
      // Share measurements only within one resize delivery and one typography context.
      const fits = new Map<string, Fit>();
      for (const { target, contentRect } of entries) {
        const current = labels.get(target);
        if (!current || !contentRect.width) continue;
        const key = contentRect.width + ":" + current.key;
        const fit = fits.get(key) ?? current.measure();
        fits.set(key, fit);
        current.update(fit);
      }
    });
    labels.set(root, label);
    observer.observe(root);
    return () => {
      labels.delete(root);
      observer?.unobserve(root);
    };
  };
}

const LabelObserver = createContext<ReturnType<
  typeof createLabelObserver
> | null>(null);

export function VariationLabelGroup({ children }: { children: ReactNode }) {
  const [observe] = useState(createLabelObserver);
  return (
    <LabelObserver.Provider value={observe}>{children}</LabelObserver.Provider>
  );
}

export default function VariationLabel({
  number,
  name,
  size = "md",
  weight = size === "lg" ? "medium" : "semibold",
  maxWidth,
  disableTooltip = false,
  fadeOverflow = false,
}: VariationLabelProps) {
  // Root always fills the available width so the ResizeObserver re-measures on grow.
  const rootRef = useRef<HTMLDivElement>(null);
  const numberRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const observe = useContext(LabelObserver);
  const [fit, setFit] = useState<Fit>("full");
  const hideName = fit === "hidden";
  const isTruncated = fit !== "full";

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const measure = (): Fit => {
      const rootWidth = root.clientWidth;
      const numberWidth = numberRef.current?.offsetWidth ?? 0;
      const available = rootWidth - numberWidth - FLEX_GAP_PX;
      // Hidden text remains mounted so its full width stays measurable.
      if (available >= (textRef.current?.scrollWidth ?? 0)) return "full";
      return rootWidth > 0 && available < MIN_NAME_WIDTH_PX
        ? "hidden"
        : "truncated";
    };

    if (observe) {
      return observe(root, {
        key: [size, weight, number, name].join(":"),
        measure,
        update: setFit,
      });
    }
    const check = () => setFit(measure());
    if (!isLayoutDeferred(root)) check();
    const observer = new ResizeObserver(check);
    observer.observe(root);
    return () => observer.disconnect();
  }, [name, size, number, weight, observe]);

  const content = (
    <Flex align="center" gap={hideName ? "0" : "1"} minWidth="0">
      <VariationNumber ref={numberRef} number={number} />
      <Box
        minWidth="0"
        flexGrow={hideName ? "0" : "1"}
        width={hideName ? "0" : undefined}
        overflow="hidden"
        className={clsx(
          fadeOverflow && styles.fadeOverflow,
          isTruncated && styles.truncated,
        )}
      >
        <Text
          ref={textRef}
          as="div"
          size={size}
          weight={weight}
          color="text-mid"
          truncate
        >
          {name}
        </Text>
      </Box>
    </Flex>
  );

  if (disableTooltip) {
    return (
      <Box ref={rootRef} minWidth="0" maxWidth={maxWidth}>
        {content}
      </Box>
    );
  }

  return (
    <Box ref={rootRef} minWidth="0" maxWidth={maxWidth}>
      <Tooltip content={name} enabled={hideName || isTruncated} side="top">
        {content}
      </Tooltip>
    </Box>
  );
}
