import {
  FeatureUsageRange,
  FeatureUsageResultInterface,
  FeatureUsageResultRow,
  featureUsageResultValidator,
} from "shared/validators";
import { MakeModelClass } from "./BaseModel";

const BaseClass = MakeModelClass({
  schema: featureUsageResultValidator,
  collectionName: "featureusageresults",
  idPrefix: "fur_",
  additionalIndexes: [
    {
      fields: {
        organization: 1,
        feature: 1,
        datasource: 1,
        range: 1,
      },
      unique: true,
    },
    // Results nobody has viewed for 30 days
    { fields: { dateUpdated: 1 }, expireAfterSeconds: 30 * 24 * 60 * 60 },
  ],
});

type ResultKey = {
  feature: string;
  datasource: string;
  range: FeatureUsageRange;
};

/** Rows as saved: each distinct value once, with rows pointing to it. */
export function storeFeatureUsageRows(
  rows: FeatureUsageResultRow[],
): Pick<FeatureUsageResultInterface, "values" | "rows"> {
  const values: string[] = [];
  const positions = new Map<string, number>();
  return {
    values,
    rows: rows.map(({ value, ...row }) => {
      let valueIndex = positions.get(value);
      if (valueIndex === undefined) {
        valueIndex = values.push(value) - 1;
        positions.set(value, valueIndex);
      }
      return { ...row, valueIndex };
    }),
  };
}

/** A saved result's rows with their values filled back in. */
export function readFeatureUsageRows(
  result: Pick<FeatureUsageResultInterface, "values" | "rows">,
): FeatureUsageResultRow[] {
  return result.rows.map(({ valueIndex, ...row }) => ({
    ...row,
    value: result.values[valueIndex] ?? "",
  }));
}

// Access is checked by the caller against the Feature Flag and Data Source
export class FeatureUsageResultModel extends BaseClass {
  protected canRead() {
    return true;
  }

  protected canCreate() {
    return true;
  }

  protected canUpdate() {
    return true;
  }

  protected canDelete() {
    return true;
  }

  public async getLatest(key: ResultKey) {
    return this._findOne({
      feature: key.feature,
      datasource: key.datasource,
      range: key.range,
    });
  }

  /**
   * Saves a run. A failed run keeps the last good rows if they came from the
   * same query, and records the error and when it happened.
   */
  public async save(
    key: ResultKey,
    run:
      | (Pick<
          FeatureUsageResultInterface,
          "bucket" | "start" | "end" | "queryHash"
        > & { rows: FeatureUsageResultRow[] })
      | (Pick<
          FeatureUsageResultInterface,
          "bucket" | "start" | "end" | "queryHash"
        > & { error: string }),
  ): Promise<FeatureUsageResultInterface> {
    const result =
      "rows" in run ? { ...run, ...storeFeatureUsageRows(run.rows) } : run;
    const existing = await this.getLatest(key);
    const update = (saved: FeatureUsageResultInterface | null) =>
      "error" in result
        ? saved && saved.queryHash === result.queryHash
          ? { error: result.error, failedAt: new Date() }
          : {
              ...result,
              values: [],
              rows: [],
              ranAt: undefined,
              failedAt: new Date(),
            }
        : {
            ...result,
            ranAt: new Date(),
            error: undefined,
            failedAt: undefined,
          };
    if (existing) {
      return this._updateOne(existing, update(existing));
    }
    try {
      return await this._createOne({
        ...key,
        ...result,
        values: "values" in result ? result.values : [],
        rows: "rows" in result ? result.rows : [],
        ...("error" in result
          ? { failedAt: new Date() }
          : { ranAt: new Date() }),
      });
    } catch (e) {
      // Another server saved the same key first
      const saved = await this.getLatest(key);
      if (!saved) throw e;
      return this._updateOne(saved, update(saved));
    }
  }

  /**
   * Deletes a Feature Flag's results past the most recent `keep`, but only
   * ones updated before `staleBefore`. A fresh result is never deleted, so
   * cycling through options can't force its query to run again.
   */
  public async prune(feature: string, keep: number, staleBefore: Date) {
    const results = await this._find(
      { feature },
      {
        sort: { dateUpdated: -1 },
        skip: keep,
        projection: { values: 0, rows: 0 },
      },
    );
    await Promise.all(
      results
        .filter((r) => r.dateUpdated < staleBefore)
        .map((r) => this._deleteOne(r)),
    );
  }
}
