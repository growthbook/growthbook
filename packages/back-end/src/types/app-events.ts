// Every event the back end logs, mapped to its properties. `logEvent` and the
// trackEvent helpers are checked against this, so a new event has to be added
// here first.
export type AppEvents = {
  "AI Usage": {
    type: string;
    model: string;
    provider?: string;
    numPromptTokensUsed?: number;
    numCompletionTokensUsed?: number;
    numRetriedTokensUsed?: number;
    numCacheReadTokens?: number;
    numCacheWriteTokens?: number;
    spendUsd?: number;
    usedDefaultPrompt: boolean;
    usedOwnKey: boolean;
    outcome: string;
  };
  // An org admin turned a data retention policy on or off
  "Data Retention Policy Changed": {
    policy: string;
    enabled: boolean;
  };
  // One per step of each daily data retention run
  "Data Retention Step": {
    step: string;
    outcome: string;
    orgs: number;
    batches: number;
    durationMs: number;
    deleted: number;
    chunksDeleted?: number;
    oldestAgeDays?: number;
  };
  // The num*Flagged counts are metrics where that adjustment's impact is large
  "Experiment Adjustment Impact": {
    numMetrics: number;
    numPostStratificationFlagged: number;
    numCupedFlagged: number;
    numPriorFlagged: number;
    numCappingFlagged: number;
  };
  // A visual changeset counts once it has a change in it
  "Experiment Implementation Added": {
    type: "feature" | "visual" | "redirect";
    experiment_status: string;
    entity_id_hash: string;
  };
  "Experiment Started": {
    source: string;
    hasDatasource: boolean;
    hasExperimentAssignmentQuery: boolean;
  };
  "Experiment Stopped": {
    source: string;
    result?: string;
  };
  "MCP Request": {
    tool: string;
    mcpVersion?: string;
    transport?: string;
    client?: string;
    authType: string;
    apiKeyId?: string;
    path: string;
    method: string;
    statusCode: number;
    latencyMs: number;
  };
  "Request Completed": {
    path: string;
    method: string;
    statusCode: number;
    latencyMs: number;
    reqContentSize?: number;
    resContentSize: number;
  };
  // Error text stays out: it can hold a customer's SQL or table names.
  "Saved Group Import Ended":
    | { outcome: "refused"; datasourceType: string }
    | {
        outcome: "success" | "error" | "expired" | "timeLimit";
        datasourceType: string;
        durationMs: number;
        members: number | null;
        bytes: number | null;
      };
  // One event per revision action, e.g. "Revision Review Requested"
  [name: `Revision ${string}`]: {
    resource: string;
    action: string;
    actor: string;
    entity_id_hash?: string;
    revision_id_hash?: string;
    revision_version?: number;
    // Only on a feature's "Revision Published"
    sdk_connected?: boolean;
  };
};

export type AppEventName = keyof AppEvents;

declare module "@growthbook/growthbook" {
  interface Register {
    events: AppEvents;
  }
}
