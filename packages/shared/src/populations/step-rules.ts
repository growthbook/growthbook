import type { DataSourceInterface } from "shared/types/datasource";

export type PopulationRuleDatasource = Pick<
  DataSourceInterface,
  "id" | "settings"
>;

/** What every step of a Population is checked against, whatever it reads. */
export type PopulationStepRules = {
  userIdTypes: string[];
  datasource: PopulationRuleDatasource;
};

export type ResolvedStepResult<Resolved> =
  | { ok: true; resolved: Resolved }
  | { ok: false; violations: string[] };
