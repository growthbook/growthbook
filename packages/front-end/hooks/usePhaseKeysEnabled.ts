import { useFeatureIsOn } from "@growthbook/growthbook-react";
import { isCloud } from "@/services/env";

/** The flag only gates cloud; self-hosted instances may not reach our CDN. */
export function usePhaseKeysEnabled(): boolean {
  const flagOn = useFeatureIsOn("phase-keys");
  return flagOn || !isCloud();
}
