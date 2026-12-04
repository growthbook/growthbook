import type { IconType } from "react-icons";
import { PiBookOpen, PiChats, PiQuestion, PiSparkle } from "react-icons/pi";
import type { CommercialFeature } from "shared/enterprise";
import { docSections, docsOrigin } from "@/components/docSections";

// The release the What's New eyebrow and the release-notes Quick link name.
export const WHATS_NEW_RELEASE = "5.2";

export type Slide = {
  eyebrow: string;
  title: string;
  body: string;
  cta: string;
  href: string;
  external: boolean;
  // Shows the paid badge when the org doesn't have it.
  commercialFeature?: CommercialFeature;
};

export const WHATS_NEW_SLIDES: Slide[] = [
  {
    eyebrow: `New in ${WHATS_NEW_RELEASE}`,
    title: "User Journeys",
    body: "See the paths people take before and after any event, then turn a path into a funnel in one click.",
    cta: "Try it",
    href: "/product-analytics/explore/journey",
    external: false,
  },
  {
    eyebrow: "New",
    title: "Agent Skills",
    body: "Let AI coding agents create Feature Flags, set up experiments, and read results in GrowthBook.",
    cta: "Set up",
    href: `${docsOrigin}/integrations/ai-agents/agent-skills/`,
    external: true,
  },
  // shortcut: these 3 slides (Dev Tools, Code Refs, Data Pipeline Mode) copy GetStarted's
  // advancedFeatureList and drift if its copy changes; dedupe when GetStarted is retired.
  {
    eyebrow: "Advanced feature",
    title: "Dev Tools",
    body: "Debug Feature Flags & experiments",
    cta: "Install",
    href: docsOrigin + docSections.devTools,
    external: true,
  },
  {
    eyebrow: "Advanced feature",
    title: "Code Refs",
    body: "See exactly where flags appear in code",
    cta: "Set up",
    href: docsOrigin + docSections.codeReferences,
    external: true,
    commercialFeature: "code-references",
  },
  {
    eyebrow: "Advanced feature",
    title: "Data Pipeline Mode",
    body: "Use temp tables for intermediate steps",
    cta: "Enable",
    href: docsOrigin + docSections.pipelineMode,
    external: true,
    commercialFeature: "pipeline-mode",
  },
];

// shortcut: URLs copied from GetStarted DocumentationSidebar, dedupe when GetStarted is retired.
export const QUICK_LINKS: { label: string; href: string; Icon: IconType }[] = [
  { label: "Docs", href: `${docsOrigin}/`, Icon: PiBookOpen },
  {
    label: `${WHATS_NEW_RELEASE} release notes`,
    href: `https://github.com/growthbook/growthbook/releases/tag/v${WHATS_NEW_RELEASE}.0`,
    Icon: PiSparkle,
  },
  {
    label: "Community Slack",
    href: "https://slack.growthbook.io/?ref=getstarted",
    Icon: PiChats,
  },
  { label: "FAQs", href: `${docsOrigin}/faq`, Icon: PiQuestion },
];

// The slide autoplay shows after `index`, or null once every slide has shown
// once since autoplay started on `start`.
export function nextSlide(
  index: number,
  count: number,
  start: number,
): number | null {
  const next = (index + 1) % count;
  return next === start ? null : next;
}
