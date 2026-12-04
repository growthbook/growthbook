import {
  CSSProperties,
  FocusEvent,
  KeyboardEvent,
  ReactElement,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Box, Flex, IconButton, Theme, VisuallyHidden } from "@radix-ui/themes";
import { PiCaretLeft, PiCaretRight, PiPause, PiPlay } from "react-icons/pi";
import clsx from "clsx";
import Heading from "@/ui/Heading";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import PaidFeatureBadge from "@/components/GetStarted/PaidFeatureBadge";
import useMediaQuery from "@/hooks/useMediaQuery";
import { WHATS_NEW_SLIDES, nextSlide } from "./content";
import styles from "./Home.module.scss";

const ADVANCE_MS = 6000;
const slides = WHATS_NEW_SLIDES;

export default function WhatsNew(): ReactElement {
  const id = useId();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState<boolean | null>(null);
  const [start, setStart] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  const isPlaying = playing ?? !reducedMotion;
  const advancing = isPlaying && !hovered && !focused;

  useEffect(() => {
    if (!advancing) return;
    const timer = setTimeout(() => {
      const next = nextSlide(index, slides.length, start);
      if (next === null) setPlaying(false);
      else setIndex(next);
    }, ADVANCE_MS);
    return () => clearTimeout(timer);
  }, [advancing, index, start]);

  const show = (i: number) => {
    setPlaying(false);
    setIndex((i + slides.length) % slides.length);
  };
  const togglePlay = () => {
    if (isPlaying) {
      setPlaying(false);
      return;
    }
    setStart(index);
    setPlaying(true);
    setHovered(false);
    setFocused(false);
  };
  const onTabKey = (e: KeyboardEvent, i: number) => {
    const to =
      e.key === "ArrowRight"
        ? i + 1
        : e.key === "ArrowLeft"
          ? i - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? slides.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    const wrapped = (to + slides.length) % slides.length;
    show(wrapped);
    tabs.current[wrapped]?.focus();
  };

  return (
    <Theme appearance="dark" hasBackground={false} asChild>
      <section
        aria-roledescription="carousel"
        aria-label="What's New"
        className={styles.whatsNew}
        onPointerEnter={(e) => {
          if (e.pointerType !== "touch") setHovered(true);
        }}
        onPointerLeave={() => setHovered(false)}
        onFocus={(e: FocusEvent<HTMLElement>) => {
          if (e.target.matches(":focus-visible")) setFocused(true);
        }}
        onBlur={(e: FocusEvent<HTMLElement>) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
        }}
      >
        <VisuallyHidden>
          <Heading as="h2">What&apos;s New</Heading>
        </VisuallyHidden>
        <Box
          className={styles.slideTrack}
          style={{ "--slide": index } as CSSProperties}
          aria-live={advancing ? "off" : "polite"}
        >
          {slides.map((slide, i) => (
            <Flex
              key={slide.title}
              id={`${id}-slide-${i}`}
              role="tabpanel"
              aria-roledescription="slide"
              aria-label={`${i + 1} of ${slides.length}`}
              direction="column"
              align="start"
              gap="2"
              className={clsx(styles.slide, { [styles.active]: i === index })}
            >
              <Box className={styles.eyebrow}>
                <Text size="sm" weight="semibold" textTransform="uppercase">
                  {slide.eyebrow}
                </Text>
              </Box>
              <Heading as="h3" size="md" color="text-high">
                {slide.title}
              </Heading>
              <Box maxWidth="34ch">
                <Text as="p" color="text-high" m="0">
                  {slide.body}
                </Text>
              </Box>
              <Flex align="center" gap="2" mt="1">
                <Link
                  href={slide.href}
                  external={slide.external}
                  color="inherit"
                  weight="bold"
                  underline="always"
                >
                  {slide.cta}
                </Link>
                {slide.commercialFeature ? (
                  <PaidFeatureBadge
                    commercialFeature={slide.commercialFeature}
                  />
                ) : null}
              </Flex>
            </Flex>
          ))}
        </Box>
        <Flex align="center" gap="2" className={styles.slideControls}>
          <Flex role="tablist" aria-label="Slides" align="center">
            {slides.map((slide, i) => (
              <Tooltip key={slide.title} content={slide.title}>
                <IconButton
                  ref={(el) => {
                    tabs.current[i] = el;
                  }}
                  type="button"
                  role="tab"
                  variant="ghost"
                  color="gray"
                  size="1"
                  aria-selected={i === index}
                  aria-controls={`${id}-slide-${i}`}
                  aria-label={slide.title}
                  tabIndex={i === index ? 0 : -1}
                  className={styles.dotTab}
                  // Radix ghost buttons carry a negative margin.
                  m="0"
                  onClick={() => show(i)}
                  onKeyDown={(e) => onTabKey(e, i)}
                >
                  <span
                    className={clsx(styles.dot, {
                      [styles.active]: i === index,
                    })}
                  />
                </IconButton>
              </Tooltip>
            ))}
          </Flex>
          <Box flexGrow="1" />
          <ControlButton
            label={isPlaying ? "Pause slides" : "Play slides"}
            onClick={togglePlay}
          >
            {isPlaying ? <PiPause /> : <PiPlay />}
          </ControlButton>
          <ControlButton label="Previous slide" onClick={() => show(index - 1)}>
            <PiCaretLeft />
          </ControlButton>
          <ControlButton label="Next slide" onClick={() => show(index + 1)}>
            <PiCaretRight />
          </ControlButton>
        </Flex>
      </section>
    </Theme>
  );
}

function ControlButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactElement;
}): ReactElement {
  return (
    <Tooltip content={label}>
      <IconButton
        type="button"
        variant="ghost"
        color="gray"
        size="2"
        aria-label={label}
        // Radix ghost buttons carry a negative margin.
        m="0"
        onClick={onClick}
      >
        {children}
      </IconButton>
    </Tooltip>
  );
}
