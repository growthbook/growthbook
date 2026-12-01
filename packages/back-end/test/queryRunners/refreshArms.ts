import {
  DEBOUNCED_REFRESH,
  FAST_REFRESH,
  RefreshPolicy,
} from "back-end/src/queryRunners/QueryRunner";

// One row per arm of the query-runner-fast-refresh flag.
export const ARMS = [
  { arm: "fast refresh", flag: true, policy: FAST_REFRESH },
  { arm: "debounced refresh", flag: false, policy: DEBOUNCED_REFRESH },
];

// Time from arming a pass after a quiet period to its first read.
export const passDelay = (policy: RefreshPolicy): number => policy.debounceMs;
