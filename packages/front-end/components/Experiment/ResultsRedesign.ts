import { createContext, useContext } from "react";

export const RESULTS_REDESIGN_FLAG = "experiment-results-redesign-v1";

export const ResultsRedesignContext = createContext(false);

export function useResultsRedesign(): boolean {
  return useContext(ResultsRedesignContext);
}
