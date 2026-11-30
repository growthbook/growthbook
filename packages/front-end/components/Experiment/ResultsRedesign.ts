import { createContext, useContext } from "react";

export const RESULTS_REDESIGN_FLAG = "experiment-results-redesign-v1";

// Which results design (experiment-results-redesign-v1) a component is in.
export const ResultsRedesignContext = createContext(false);

export function useResultsRedesign(): boolean {
  return useContext(ResultsRedesignContext);
}
