import { useState } from "react";
import { IconButton } from "@radix-ui/themes";
import { PiArrowClockwise } from "react-icons/pi";
import Tooltip from "@/ui/Tooltip";
import { FocusableTooltip } from "./PopulationBadges";

export default function RefreshButton({
  label,
  blockedReason,
  refresh,
  setError,
}: {
  label: string;
  blockedReason: string | null;
  refresh: () => Promise<unknown>;
  setError: (error: string | null) => void;
}) {
  const [refreshing, setRefreshing] = useState(false);
  if (blockedReason) {
    return (
      <FocusableTooltip content={blockedReason}>
        <IconButton
          variant="outline"
          color="gray"
          size="2"
          aria-label={label}
          disabled
        >
          <PiArrowClockwise />
        </IconButton>
      </FocusableTooltip>
    );
  }
  return (
    <Tooltip content={label}>
      <IconButton
        variant="outline"
        color="gray"
        size="2"
        aria-label={label}
        loading={refreshing}
        onClick={() => {
          setError(null);
          setRefreshing(true);
          refresh()
            .catch((e) => setError(e.message))
            .finally(() => setRefreshing(false));
        }}
      >
        <PiArrowClockwise />
      </IconButton>
    </Tooltip>
  );
}
