import { FeatureEnvironment } from "shared/types/feature";
import { getEnabledHoldoutEnvironments } from "shared/util";
import Link from "@/ui/Link";
import Text from "@/ui/Text";
import Tooltip from "@/ui/Tooltip";
import Frame from "@/ui/Frame";
import Heading from "@/ui/Heading";

export default function HoldoutEnvironments({
  environments,
  editEnvironments,
  blockedReason,
}: {
  environments: Record<string, FeatureEnvironment>;
  editEnvironments: (() => void) | null;
  blockedReason: string | null;
}) {
  return (
    <Frame>
      <div className="d-flex flex-row align-items-center justify-content-between text-dark mb-2">
        <Heading color="text-high" as="h4" size="sm" mb="0">
          Included Environments
        </Heading>
        <div className="flex-1" />
        {editEnvironments ? (
          <Tooltip content={blockedReason} enabled={!!blockedReason}>
            <span tabIndex={blockedReason ? 0 : undefined}>
              <Link onClick={editEnvironments} disabled={!!blockedReason}>
                <Text weight="semibold">Edit</Text>
              </Link>
            </span>
          </Tooltip>
        ) : null}
      </div>
      <div>{getEnabledHoldoutEnvironments(environments).join(", ")}</div>
    </Frame>
  );
}
