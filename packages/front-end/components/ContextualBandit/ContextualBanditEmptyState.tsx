import { Box } from "@radix-ui/themes";
import Button from "@/ui/Button";
import LinkButton from "@/ui/LinkButton";
import Text from "@/ui/Text";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import { docUrl } from "@/components/DocLink";
import EmptyState from "@/components/EmptyState";

export type ContextualBanditEmptyStateKind = "no-data-source" | "ready";

const FOOTNOTES: Record<ContextualBanditEmptyStateKind, string | null> = {
  "no-data-source":
    "User still needs to connect a Data Source to gain access to Contextual Bandits.",
  ready: null,
};

export default function ContextualBanditEmptyState({
  kind,
  canAdd,
  hasContextualBanditFeature,
  onCreate,
}: {
  kind: ContextualBanditEmptyStateKind;
  canAdd: boolean;
  hasContextualBanditFeature: boolean;
  onCreate: () => void;
}) {
  const footnote = FOOTNOTES[kind];

  return (
    <Box mt="4">
      <EmptyState
        title="Automatically Personalize Experiences with Contextual Bandits"
        description="Drive more traffic to variants that perform best for groups of users"
        leftButton={
          <LinkButton
            href={docUrl("contextualBandits")}
            external
            variant="outline"
          >
            View docs
          </LinkButton>
        }
        rightButton={
          kind === "no-data-source" ? (
            <LinkButton href="/datasources">Connect data source</LinkButton>
          ) : canAdd ? (
            <PremiumTooltip
              tipPosition="left"
              popperStyle={{ top: 15 }}
              commercialFeature="contextual-bandits"
            >
              <Button onClick={onCreate} disabled={!hasContextualBanditFeature}>
                Create Contextual Bandit
              </Button>
            </PremiumTooltip>
          ) : null
        }
      />

      {footnote && (
        <Text as="p" size="sm" color="text-low" mt="3" align="center">
          {footnote}
        </Text>
      )}
    </Box>
  );
}
