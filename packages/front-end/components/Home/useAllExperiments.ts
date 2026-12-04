import { useExperiments } from "@/hooks/useExperiments";

export function useAllExperiments(): ReturnType<typeof useExperiments> {
  return useExperiments("", true);
}
