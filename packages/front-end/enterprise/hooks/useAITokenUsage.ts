import useApi from "@/hooks/useApi";
import { isCloud } from "@/services/env";

export type AITokenUsage = {
  numTokensUsed: number;
  // null when the org has no cap
  dailyLimit: number | null;
  nextResetAt: number;
};

type APIResponse = {
  status: number;
  tokenUsage: AITokenUsage;
};

type UseAITokenUsageResult = {
  data: AITokenUsage | null | undefined;
  error: Error | undefined;
  isLoading: boolean;
  mutate: () => Promise<unknown>;
};

const noRefresh = async () => undefined;

export function useAITokenUsage(): UseAITokenUsageResult {
  const { data, error, mutate } = useApi<APIResponse>("/ai/token-usage", {
    shouldRun: () => isCloud(),
  });

  if (!isCloud()) {
    return {
      data: null,
      error: undefined,
      isLoading: false,
      mutate: noRefresh,
    };
  }

  return {
    data: data?.tokenUsage,
    error,
    isLoading: !data && !error,
    mutate,
  };
}
