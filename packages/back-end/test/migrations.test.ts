/* eslint-disable @typescript-eslint/no-explicit-any */

import cloneDeep from "lodash/cloneDeep";
import {
  DEFAULT_PROPER_PRIOR_STDDEV,
  DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER,
  DEFAULT_STATS_ENGINE,
} from "shared/constants";
import omit from "lodash/omit";
import { LegacyMetricInterface } from "shared/types/metric";
import {
  DataSourceInterface,
  DataSourceSettings,
  ExposureQuery,
} from "shared/types/datasource";
import { MixpanelConnectionParams } from "shared/types/integrations/mixpanel";
import { PostgresConnectionParams } from "shared/types/integrations/postgres";
import {
  LegacyColumnRef,
  LegacyFactMetricInterface,
} from "shared/types/fact-table";
import {
  ExperimentRule,
  FeatureInterface,
  FeatureRule,
  LegacyFeatureInterface,
} from "shared/types/feature";
import { OrganizationInterface } from "shared/types/organization";
import {
  ExperimentSnapshotInterface,
  LegacyExperimentSnapshotInterface,
} from "shared/types/experiment-snapshot";
import {
  ExperimentReportResultDimension,
  LegacyReportInterface,
} from "shared/types/report";
import { Queries } from "shared/types/query";
import { ExperimentPhase } from "shared/types/experiment";
import { LegacySavedGroupInterface } from "shared/types/saved-group";
import { encryptParams } from "back-end/src/services/datasource";
import { FactMetricModel } from "back-end/src/models/FactMetricModel";
import { AnalyticsExplorationModel } from "back-end/src/models/AnalyticsExplorationModel";
import { migrateBlock } from "back-end/src/enterprise/models/DashboardModel";
import { SavedGroupModel } from "back-end/src/models/SavedGroupModel";
import {
  migrateExperimentReport,
  migrateSnapshot,
  normalizeJsonSchemaDef,
  pinLegacyRolloutSeeds,
  upgradeDatasourceObject,
  upgradeExposureQuery,
  upgradeExperimentDoc,
  upgradeFeatureRule,
  upgradeMetricDoc,
  upgradeOrganizationDoc,
  upgradeV0Feature,
} from "back-end/src/util/migrations";
import { flattenV1ToV2Rules } from "back-end/src/util/flattenRules";
import { deepFreeze } from "back-end/test/test-helpers";

describe("Fact Metric Migration", () => {
  const baseFactMetric: LegacyFactMetricInterface = {
    id: "",
    organization: "",
    owner: "",
    datasource: "",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    name: "",
    description: "",
    tags: [],
    projects: [],
    inverse: false,

    metricType: "proportion",
    numerator: {
      factTableId: "",
      column: "",
      rowFilters: [],
    },
    denominator: null,

    windowSettings: {
      type: "",
      delayUnit: "hours",
      delayValue: 0,
      windowUnit: "hours",
      windowValue: 0,
    },
    cappingSettings: {
      type: "",
      value: 0,
    },
    priorSettings: {
      override: false,
      proper: false,
      mean: 0,
      stddev: DEFAULT_PROPER_PRIOR_STDDEV,
    },

    maxPercentChange: 0.05,
    minPercentChange: 500,
    minSampleSize: 150,

    regressionAdjustmentOverride: false,
    regressionAdjustmentEnabled: true,
    regressionAdjustmentDays: 14,

    quantileSettings: null,
  };

  it("drops retired risk thresholds", () => {
    expect(
      FactMetricModel.upgradeFactMetricDoc({
        ...baseFactMetric,
        winRisk: 0.1,
        loseRisk: 3,
      }),
    ).toEqual(baseFactMetric);
  });

  it("upgrades delay hours", () => {
    const delayHours: LegacyFactMetricInterface = {
      ...baseFactMetric,
      windowSettings: {
        type: "",
        delayHours: 14,
        windowUnit: "hours",
        windowValue: 0,
      },
    };
    expect(FactMetricModel.upgradeFactMetricDoc(delayHours)).toEqual({
      ...delayHours,
      windowSettings: {
        type: "",
        delayUnit: "hours",
        delayValue: 14,
        windowUnit: "hours",
        windowValue: 0,
      },
    });
  });

  describe("ColumnRef migration", () => {
    it("upgrades filters", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          filters: ["filt_123"],
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filt_123"],
          },
        ],
      });
    });
    it("upgrades multiple filters", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          filters: ["filt_123", "filt_456"],
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filt_123"],
          },
          {
            operator: "saved_filter",
            values: ["filt_456"],
          },
        ],
      });
    });
    it("ignores empty filters array", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          filters: [],
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [],
      });
    });

    it("ignores already migrated rowFilters", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          filters: ["filt_456"],
          rowFilters: [
            {
              operator: "saved_filter",
              values: ["filt_123"],
            },
          ],
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filt_123"],
          },
        ],
      });
    });

    it("migrates inline filters", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          inlineFilters: {
            event_type: ["value1", "value2"],
          },
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [
          {
            column: "event_type",
            operator: "in",
            values: ["value1", "value2"],
          },
        ],
      });
    });
    it("migrates inline filters with a single value to =", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          inlineFilters: {
            event_type: ["value1"],
          },
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [
          {
            column: "event_type",
            operator: "=",
            values: ["value1"],
          },
        ],
      });
    });
    it("migrates multiple inline filters", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          inlineFilters: {
            event_type: ["value1", "value2"],
            user_id: ["user1"],
          },
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [
          {
            column: "event_type",
            operator: "in",
            values: ["value1", "value2"],
          },
          {
            column: "user_id",
            operator: "=",
            values: ["user1"],
          },
        ],
      });
    });
    it("ignores empty inline filters", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          inlineFilters: {},
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [],
      });
    });
    it("ignores empty arrays in inline filters", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          inlineFilters: {
            event_type: [],
          },
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [],
      });
    });
    it("ignores empty strings in arrays in inline filters", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          inlineFilters: {
            event_type: [""],
            other: ["value1", ""],
          },
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [
          {
            column: "other",
            operator: "=",
            values: ["value1"],
          },
        ],
      });
    });
    it("migrates both filters and inlineFilters", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          filters: ["filt_456"],
          inlineFilters: {
            event_type: ["value1", "value2"],
          },
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filt_456"],
          },
          {
            column: "event_type",
            operator: "in",
            values: ["value1", "value2"],
          },
        ],
      });
    });
    it("ignores filters and inlineFilters when rowFilters is defined", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          rowFilters: [],
          filters: ["filt_456"],
          inlineFilters: {
            event_type: ["value1", "value2"],
          },
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [],
      });
    });
    it("keeps a complete aggregate filter", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          rowFilters: [],
          aggregateFilterColumn: "$$count",
          aggregateFilter: ">= 1",
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [],
        aggregateFilterColumn: "$$count",
        aggregateFilter: ">= 1",
      });
    });
    it("drops an aggregate filter column with no filter", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          rowFilters: [],
          aggregateFilterColumn: "$$count",
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [],
      });
    });
    it("drops an aggregate filter with a null column", () => {
      expect(
        FactMetricModel.migrateColumnRef({
          factTableId: "ft_123",
          column: "event_name",
          rowFilters: [],
          aggregateFilter: ">= 1",
          // Mongo stores an explicit `undefined` as null
          aggregateFilterColumn: null as unknown as string,
        }),
      ).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [],
      });
    });

    it("Can unmigrate filters for API responses", () => {
      const original: LegacyColumnRef = {
        factTableId: "ft_123",
        column: "event_name",
        filters: ["filt_123", "filt_456"],
        inlineFilters: {
          event_type: ["value1", "value2"],
          single_val: ["true"],
        },
      };
      const migrated = FactMetricModel.migrateColumnRef(original);
      expect(migrated).toEqual({
        factTableId: "ft_123",
        column: "event_name",
        rowFilters: [
          {
            operator: "saved_filter",
            values: ["filt_123"],
          },
          {
            operator: "saved_filter",
            values: ["filt_456"],
          },
          {
            column: "event_type",
            operator: "in",
            values: ["value1", "value2"],
          },
          {
            column: "single_val",
            operator: "=",
            values: ["true"],
          },
        ],
      });

      const apiVersion = FactMetricModel.addLegacyFiltersToColumnRef(migrated);
      expect(apiVersion).toEqual({
        ...original,
        rowFilters: migrated.rowFilters,
      });
    });
  });
});

describe("Metric Migration", () => {
  it("updates old metric objects - earlyStart and conversion*Hours", () => {
    const baseMetric: LegacyMetricInterface = {
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "",
      id: "",
      ignoreNulls: false,
      inverse: false,
      name: "",
      organization: "",
      owner: "",
      queries: [],
      runStarted: null,
      type: "binomial",
      userIdColumns: {
        user_id: "user_id",
        anonymous_id: "anonymous_id",
      },
      cappingSettings: {
        type: "",
        value: 0,
      },
      priorSettings: {
        override: false,
        proper: false,
        mean: 0,
        stddev: DEFAULT_PROPER_PRIOR_STDDEV,
      },
      userIdTypes: ["anonymous_id", "user_id"],
    };

    const earlyStartNoConversionWindow: LegacyMetricInterface = {
      ...baseMetric,
      earlyStart: true,
    };
    expect(upgradeMetricDoc(earlyStartNoConversionWindow)).toEqual({
      ...earlyStartNoConversionWindow,
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 72.5,
        delayValue: -0.5,
        delayUnit: "hours",
      },
    });

    const earlyStartConversionWindow: LegacyMetricInterface = {
      ...baseMetric,
      earlyStart: true,
      conversionWindowHours: 50,
    };
    expect(upgradeMetricDoc(earlyStartConversionWindow)).toEqual({
      ...baseMetric,
      earlyStart: true,
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 50.5,
        delayUnit: "hours",
        delayValue: -0.5,
      },
    });

    const earlyStartConversionDelay: LegacyMetricInterface = {
      ...baseMetric,
      earlyStart: true,
      conversionDelayHours: 5,
      conversionWindowHours: 50,
    };
    expect(upgradeMetricDoc(earlyStartConversionDelay)).toEqual({
      ...baseMetric,
      earlyStart: true,
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 50,
        delayUnit: "hours",
        delayValue: 5,
      },
    });

    const conversionWindow: LegacyMetricInterface = {
      ...baseMetric,
      conversionDelayHours: 5,
      conversionWindowHours: 50,
    };
    expect(upgradeMetricDoc(conversionWindow)).toEqual({
      ...baseMetric,
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 50,
        delayUnit: "hours",
        delayValue: 5,
      },
    });
    const conversionWindowAndSettings: LegacyMetricInterface = {
      ...baseMetric,
      conversionDelayHours: 5,
      conversionWindowHours: 50,
      windowSettings: {
        type: "lookback",
        windowUnit: "days",
        windowValue: 33,
        delayHours: 3,
      },
    };
    expect(upgradeMetricDoc(conversionWindowAndSettings)).toEqual({
      ...baseMetric,
      windowSettings: {
        type: "lookback",
        windowUnit: "days",
        windowValue: 33,
        delayUnit: "hours",
        delayValue: 3,
      },
    });
    const delayHours: LegacyMetricInterface = {
      ...baseMetric,
      windowSettings: {
        type: "lookback",
        windowUnit: "days",
        windowValue: 33,
        delayHours: 3,
      },
    };
    expect(upgradeMetricDoc(delayHours)).toEqual({
      ...baseMetric,
      windowSettings: {
        type: "lookback",
        windowUnit: "days",
        windowValue: 33,
        delayUnit: "hours",
        delayValue: 3,
      },
    });
  });

  it("casts string runStarted values to Dates", () => {
    const baseMetric: LegacyMetricInterface = {
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "",
      id: "",
      ignoreNulls: false,
      inverse: false,
      name: "",
      organization: "",
      owner: "",
      queries: [],
      runStarted: null,
      type: "binomial",
      userIdColumns: {
        user_id: "user_id",
        anonymous_id: "anonymous_id",
      },
      cappingSettings: {
        type: "",
        value: 0,
      },
      priorSettings: {
        override: false,
        proper: false,
        mean: 0,
        stddev: DEFAULT_PROPER_PRIOR_STDDEV,
      },
      userIdTypes: ["anonymous_id", "user_id"],
    };

    expect(
      upgradeMetricDoc({
        ...baseMetric,
        runStarted: "2026-05-20T01:23:45.678Z" as unknown as Date,
      }).runStarted,
    ).toEqual(new Date("2026-05-20T01:23:45.678Z"));

    // Dates and nulls pass through unchanged
    const date = new Date();
    expect(
      upgradeMetricDoc({ ...baseMetric, runStarted: date }).runStarted,
    ).toBe(date);
    expect(upgradeMetricDoc(baseMetric).runStarted).toBe(null);
  });

  it("fills in description and inverse when the doc has neither", () => {
    const doc = {
      id: "m",
      type: "binomial",
    } as unknown as LegacyMetricInterface;
    expect(upgradeMetricDoc(doc)).toMatchObject({
      description: "",
      inverse: false,
    });
    expect(
      upgradeMetricDoc({ ...doc, description: "d", inverse: true }),
    ).toMatchObject({ description: "d", inverse: true });
  });

  it("fills in queries when the doc has none", () => {
    const baseMetric: LegacyMetricInterface = {
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "",
      id: "",
      ignoreNulls: false,
      inverse: false,
      name: "",
      organization: "",
      owner: "",
      queries: [],
      runStarted: null,
      type: "binomial",
      userIdColumns: {
        user_id: "user_id",
        anonymous_id: "anonymous_id",
      },
      cappingSettings: {
        type: "",
        value: 0,
      },
      priorSettings: {
        override: false,
        proper: false,
        mean: 0,
        stddev: DEFAULT_PROPER_PRIOR_STDDEV,
      },
      userIdTypes: ["anonymous_id", "user_id"],
    };

    expect(
      upgradeMetricDoc({
        ...baseMetric,
        queries: undefined as unknown as LegacyMetricInterface["queries"],
      }).queries,
    ).toEqual([]);

    const queries = [{ query: "abc", status: "succeeded", name: "q" }];
    expect(
      upgradeMetricDoc({
        ...baseMetric,
        queries: queries as LegacyMetricInterface["queries"],
      }).queries,
    ).toBe(queries);
  });

  it("updates old metric objects - cap and capping", () => {
    const baseMetric: LegacyMetricInterface = {
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "",
      id: "",
      ignoreNulls: false,
      inverse: false,
      name: "",
      organization: "",
      owner: "",
      queries: [],
      runStarted: null,
      type: "binomial",
      userIdColumns: {
        user_id: "user_id",
        anonymous_id: "anonymous_id",
      },
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 72,
        delayUnit: "hours",
        delayValue: 0,
      },
      priorSettings: {
        override: false,
        proper: false,
        mean: 0,
        stddev: DEFAULT_PROPER_PRIOR_STDDEV,
      },
      userIdTypes: ["anonymous_id", "user_id"],
    };

    const capMetric: LegacyMetricInterface = {
      ...baseMetric,
      cap: 35,
    };

    expect(upgradeMetricDoc(capMetric)).toEqual({
      ...baseMetric,
      cappingSettings: {
        type: "absolute",
        value: 35,
      },
    });

    const capZeroMetric: LegacyMetricInterface = {
      ...baseMetric,
      cap: 0,
    };

    expect(upgradeMetricDoc(capZeroMetric)).toEqual({
      ...baseMetric,
      cappingSettings: {
        type: "",
        value: 0,
      },
    });

    const cappingMetric: LegacyMetricInterface = {
      ...baseMetric,
      capping: "percentile",
      capValue: 0.99,
      cap: 35,
    };

    expect(upgradeMetricDoc(cappingMetric)).toEqual({
      ...baseMetric,
      cappingSettings: {
        type: "percentile",
        value: 0.99,
      },
    });
  });

  it("doesn't overwrite new capping settings", () => {
    const baseMetric: LegacyMetricInterface = {
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "",
      id: "",
      ignoreNulls: false,
      inverse: false,
      name: "",
      organization: "",
      owner: "",
      queries: [],
      runStarted: null,
      type: "binomial",
      userIdColumns: {
        user_id: "user_id",
        anonymous_id: "anonymous_id",
      },
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 72,
        delayUnit: "hours",
        delayValue: 0,
      },
      priorSettings: {
        override: false,
        proper: false,
        mean: 0,
        stddev: DEFAULT_PROPER_PRIOR_STDDEV,
      },
      userIdTypes: ["anonymous_id", "user_id"],
    };

    expect(
      upgradeMetricDoc({
        ...baseMetric,
        capping: "percentile",
        capValue: 0.99,
        cap: 35,
      }),
    ).toEqual({
      ...baseMetric,
      cappingSettings: {
        type: "percentile",
        value: 0.99,
      },
    });

    expect(
      upgradeMetricDoc({ ...baseMetric, capping: "", capValue: 0.99, cap: 35 }),
    ).toEqual({
      ...baseMetric,
      cappingSettings: {
        type: "",
        value: 0.99,
      },
    });

    expect(
      upgradeMetricDoc({
        ...baseMetric,
        cappingSettings: { type: "percentile", value: 0.95 },
        capValue: 0.99,
        capping: "absolute",
        cap: 35,
      }),
    ).toEqual({
      ...baseMetric,
      cappingSettings: {
        type: "percentile",
        value: 0.95,
      },
    });
  });

  it("updates old metric objects - adds prior settings", () => {
    const baseMetric: LegacyMetricInterface = {
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "",
      id: "",
      ignoreNulls: false,
      inverse: false,
      name: "",
      organization: "",
      owner: "",
      queries: [],
      runStarted: null,
      type: "binomial",
      userIdColumns: {
        user_id: "user_id",
        anonymous_id: "anonymous_id",
      },
      cappingSettings: {
        type: "",
        value: 0,
      },
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 72,
        delayUnit: "hours",
        delayValue: 0,
      },
      userIdTypes: ["anonymous_id", "user_id"],
    };

    expect(upgradeMetricDoc(baseMetric)).toEqual({
      ...baseMetric,
      priorSettings: {
        override: false,
        proper: false,
        mean: 0,
        stddev: DEFAULT_PROPER_PRIOR_STDDEV,
      },
    });
  });

  it("updates old metric objects - userIdType", () => {
    const baseMetric: LegacyMetricInterface = {
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "",
      id: "",
      ignoreNulls: false,
      inverse: false,
      name: "",
      organization: "",
      owner: "",
      queries: [],
      runStarted: null,
      type: "binomial",
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 72,
        delayUnit: "hours",
        delayValue: 0,
      },
      cappingSettings: {
        type: "",
        value: 0,
      },
      priorSettings: {
        override: false,
        proper: false,
        mean: 0,
        stddev: DEFAULT_PROPER_PRIOR_STDDEV,
      },
    };

    const userId: LegacyMetricInterface = {
      ...baseMetric,
      userIdType: "user",
    };
    expect(upgradeMetricDoc(userId)).toEqual({
      ...userId,
      userIdTypes: ["user_id"],
      userIdColumns: {
        user_id: "user_id",
      },
    });

    const anonymousId: LegacyMetricInterface = {
      ...baseMetric,
      userIdType: "anonymous",
    };
    expect(upgradeMetricDoc(anonymousId)).toEqual({
      ...anonymousId,
      userIdTypes: ["anonymous_id"],
      userIdColumns: {
        anonymous_id: "anonymous_id",
      },
    });

    const either: LegacyMetricInterface = {
      ...baseMetric,
      userIdType: "either",
    };
    expect(upgradeMetricDoc(either)).toEqual({
      ...either,
      userIdTypes: ["anonymous_id", "user_id"],
      userIdColumns: {
        user_id: "user_id",
        anonymous_id: "anonymous_id",
      },
    });

    const userIdTypesAlreadyDefined: LegacyMetricInterface = {
      ...baseMetric,
      userIdType: "either",
      userIdTypes: ["blah"],
    };
    expect(upgradeMetricDoc(userIdTypesAlreadyDefined)).toEqual({
      ...userIdTypesAlreadyDefined,
      userIdColumns: {
        blah: "blah",
      },
    });
  });

  it("updates old metric objects - userIdColumns", () => {
    const baseMetric: LegacyMetricInterface = {
      datasource: "",
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "",
      id: "",
      ignoreNulls: false,
      inverse: false,
      name: "",
      organization: "",
      owner: "",
      queries: [],
      runStarted: null,
      type: "binomial",
      userIdTypes: ["anonymous_id", "user_id"],
      windowSettings: {
        type: "conversion",
        windowUnit: "hours",
        windowValue: 72,
        delayUnit: "hours",
        delayValue: 0,
      },
      cappingSettings: {
        type: "",
        value: 0,
      },
      priorSettings: {
        override: false,
        proper: false,
        mean: 0,
        stddev: DEFAULT_PROPER_PRIOR_STDDEV,
      },
    };

    const userIdCol: LegacyMetricInterface = {
      ...baseMetric,
      userIdColumn: "foo",
    };
    expect(upgradeMetricDoc(userIdCol)).toEqual({
      ...userIdCol,
      userIdColumns: {
        user_id: "foo",
        anonymous_id: "anonymous_id",
      },
    });

    const anonymousIdCol: LegacyMetricInterface = {
      ...baseMetric,
      anonymousIdColumn: "foo",
    };
    expect(upgradeMetricDoc(anonymousIdCol)).toEqual({
      ...anonymousIdCol,
      userIdColumns: {
        user_id: "user_id",
        anonymous_id: "foo",
      },
    });

    const userIdColumnsAlreadyDefined: LegacyMetricInterface = {
      ...baseMetric,
      userIdColumn: "foo",
      anonymousIdColumn: "bar",
      userIdColumns: {
        user_id: "userid",
        anonymous_id: "anonid",
      },
    };
    expect(upgradeMetricDoc(userIdColumnsAlreadyDefined)).toEqual({
      ...userIdColumnsAlreadyDefined,
    });
  });
});

describe("Datasource Migration", () => {
  it("adds settings when missing completely", () => {
    const datasource: DataSourceInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      id: "",
      description: "",
      name: "",
      organization: "",
      params: encryptParams({
        projectId: "",
        secret: "",
        username: "",
      } as MixpanelConnectionParams),
      type: "mixpanel",
    } as DataSourceInterface;

    expect(upgradeDatasourceObject({ ...datasource }).settings).toEqual({
      userIdTypes: [
        {
          userIdType: "user_id",
          description: "Logged-in user id",
        },
        {
          userIdType: "anonymous_id",
          description: "Anonymous visitor id",
        },
      ],
      exposureDimensionSettings: [],
    });
  });
  it("updates old datasource objects - userIdTypes", () => {
    const baseDatasource: DataSourceInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      id: "",
      description: "",
      name: "",
      organization: "",
      params: encryptParams({
        projectId: "",
        secret: "",
        username: "",
      } as MixpanelConnectionParams),
      settings: {},
      type: "mixpanel",
    };

    const noUserIdTypes: DataSourceSettings = {};
    expect(
      upgradeDatasourceObject({
        ...baseDatasource,
        settings: { ...noUserIdTypes },
      }).settings,
    ).toEqual({
      userIdTypes: [
        {
          userIdType: "user_id",
          description: "Logged-in user id",
        },
        {
          userIdType: "anonymous_id",
          description: "Anonymous visitor id",
        },
      ],
      exposureDimensionSettings: [],
    });

    const userIdTypes: DataSourceSettings = {
      userIdTypes: [
        {
          userIdType: "foo",
          description: "",
        },
      ],
    };
    expect(
      upgradeDatasourceObject({
        ...baseDatasource,
        settings: { ...userIdTypes },
      }).settings,
    ).toEqual({
      ...userIdTypes,
      exposureDimensionSettings: [],
    });
  });

  it("updates old datasource objects - experimentQuery", () => {
    const ds: DataSourceInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      description: "",
      id: "",
      name: "",
      organization: "",
      params: encryptParams({
        database: "",
        defaultSchema: "",
        host: "",
        password: "",
        port: 123,
        ssl: false,
        user: "",
      } as PostgresConnectionParams),
      settings: {
        userIdTypes: [
          {
            userIdType: "user_id",
            description: "Logged-in user id",
          },
          {
            userIdType: "anonymous_id",
            description: "Anonymous visitor id",
          },
        ],
        experimentDimensions: ["foo"],
        queries: {
          experimentsQuery: "testing",
        },
      },
      type: "postgres",
    };

    expect(upgradeDatasourceObject(cloneDeep(ds)).settings).toEqual({
      ...ds.settings,
      exposureDimensionSettings: [{ dimension: "exp:foo", precompute: false }],
      queries: {
        experimentsQuery: "testing",
        exposure: [
          {
            id: "user_id",
            description: "",
            dimensions: ["foo"],
            name: "Logged-in User Experiments",
            query: "testing",
            userIdType: "user_id",
            userIdTypes: ["user_id"],
            postStratificationDimensions: [],
          },
          {
            id: "anonymous_id",
            description: "",
            dimensions: ["foo"],
            name: "Anonymous Visitor Experiments",
            query: "testing",
            userIdType: "anonymous_id",
            userIdTypes: ["anonymous_id"],
            postStratificationDimensions: [],
          },
        ],
      },
    });
  });

  it("updates old datasource objects - no experiment query", () => {
    const ds: DataSourceInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      id: "",
      name: "",
      description: "",
      organization: "",
      params: encryptParams({
        database: "",
        defaultSchema: "test",
        host: "",
        password: "",
        port: 123,
        ssl: false,
        user: "",
      } as PostgresConnectionParams),
      settings: {
        userIdTypes: [
          {
            userIdType: "user_id",
            description: "Logged-in user id",
          },
          {
            userIdType: "anonymous_id",
            description: "Anonymous visitor id",
          },
        ],
      },
      type: "postgres",
    };

    expect(upgradeDatasourceObject(cloneDeep(ds)).settings).toEqual({
      ...ds.settings,
      exposureDimensionSettings: [],
      queries: {
        exposure: [
          {
            id: "user_id",
            description: "",
            dimensions: [],
            name: "Logged-in User Experiments",
            query:
              "SELECT\n  user_id as user_id,\n  received_at as timestamp,\n  experiment_id as experiment_id,\n  variation_id as variation_id\nFROM \n  test.experiment_viewed",
            userIdType: "user_id",
            userIdTypes: ["user_id"],
            postStratificationDimensions: [],
          },
          {
            id: "anonymous_id",
            description: "",
            dimensions: [],
            name: "Anonymous Visitor Experiments",
            query:
              "SELECT\n  anonymous_id as anonymous_id,\n  received_at as timestamp,\n  experiment_id as experiment_id,\n  variation_id as variation_id\nFROM \n  test.experiment_viewed",
            userIdType: "anonymous_id",
            userIdTypes: ["anonymous_id"],
            postStratificationDimensions: [],
          },
        ],
      },
    });
  });

  it("normalizes exposure query identifier types", () => {
    const datasource = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      id: "",
      name: "",
      description: "",
      organization: "",
      params: "",
      settings: {
        queries: {
          exposure: [
            {
              id: "legacy",
              name: "Legacy",
              userIdType: "user_id",
              dimensions: [],
              query: "SELECT user_id",
            },
            {
              id: "multi",
              name: "Multi",
              userIdType: "anonymous_id",
              userIdTypes: ["user_id", "anonymous_id"],
              dimensions: [],
              query: "SELECT user_id, anonymous_id",
            },
          ],
        },
      },
      type: "mixpanel",
    } as DataSourceInterface;

    const exposureQueries = upgradeDatasourceObject(cloneDeep(datasource))
      .settings.queries?.exposure;

    expect(exposureQueries?.[0]).toMatchObject({
      userIdType: "user_id",
      userIdTypes: ["user_id"],
    });
    // The legacy identifier is frozen, so it doesn't follow userIdTypes[0].
    expect(exposureQueries?.[1]).toMatchObject({
      userIdType: "anonymous_id",
      userIdTypes: ["user_id", "anonymous_id"],
    });
  });

  it("fills a missing legacy identifier from userIdTypes and drops empty scalars", () => {
    expect(
      upgradeExposureQuery({
        id: "q",
        name: "Q",
        userIdType: "",
        userIdTypes: ["user_id", "anonymous_id"],
        dimensions: [],
        query: "",
      }),
    ).toMatchObject({ userIdType: "user_id" });
    expect(
      upgradeExposureQuery({
        id: "q",
        name: "Q",
        userIdType: "",
        userIdTypes: [],
        dimensions: [],
        query: "",
      }).userIdTypes,
    ).toEqual([]);
  });

  it("upgrades exposure queries idempotently", () => {
    const queries: ExposureQuery[] = [
      {
        id: "legacy",
        name: "Legacy",
        userIdType: "user_id",
        dimensions: [],
        query: "",
      } as unknown as ExposureQuery,
      {
        id: "multi",
        name: "Multi",
        userIdType: "anonymous_id",
        userIdTypes: ["user_id", "anonymous_id"],
        dimensions: [],
        query: "",
      },
    ];
    const once = queries.map((q) => upgradeExposureQuery(cloneDeep(q)));
    const twice = once.map((q) => upgradeExposureQuery(cloneDeep(q)));
    expect(twice).toEqual(once);
  });

  it("migrates pipelineSettings: add mode if not existing", () => {
    const baseDatasource: DataSourceInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      id: "",
      description: "",
      name: "",
      organization: "",
      params: encryptParams({
        projectId: "",
        secret: "",
        username: "",
      } as MixpanelConnectionParams),
      settings: {
        pipelineSettings: {
          allowWriting: true,
        } as any,
      },
      type: "mixpanel",
    } as DataSourceInterface;

    const upgraded = upgradeDatasourceObject(cloneDeep(baseDatasource));
    expect(upgraded.settings?.pipelineSettings).toBeDefined();
    expect(upgraded.settings?.pipelineSettings?.mode).toBe("ephemeral");
    expect(upgraded.settings?.pipelineSettings?.allowWriting).toBe(true);
  });

  it("migrates pipelineSettings: does not change mode if it exists", () => {
    const baseDatasource: DataSourceInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      id: "",
      description: "",
      name: "",
      organization: "",
      params: encryptParams({
        projectId: "",
        secret: "",
        username: "",
      } as MixpanelConnectionParams),
      settings: {
        pipelineSettings: {
          allowWriting: false,
          mode: "incremental",
        } as any,
      },
      type: "mixpanel",
    } as DataSourceInterface;

    const upgraded = upgradeDatasourceObject(cloneDeep(baseDatasource));
    expect(upgraded.settings?.pipelineSettings).toBeDefined();
    expect(upgraded.settings?.pipelineSettings?.mode).toBe("incremental");
    expect(upgraded.settings?.pipelineSettings?.allowWriting).toBe(false);
  });
});

// v0 -> v1 feature document upgrade. These tests exercise the pipeline
// `upgradeV0Feature` runs: redistributing legacy top-level `rules` +
// `environments` arrays into `environmentSettings[env].rules`, moving the
// old `draft` field into `legacyDraft`, and backfilling version/jsonSchema.
// Note: the "doesn't overwrite new feature objects" test below demonstrates
// that the upgrader is a no-op on v1 inputs. In production the 3-way branch
// in FeatureModel.migrateRawFeatureToV2 never invokes this function on v1 or
// v2 documents — v0 is identified by the absence of `environmentSettings`.
describe("v0 Feature Migration", () => {
  it("updates old feature objects", () => {
    const rule: FeatureRule = {
      id: "fr_123",
      type: "force",
      value: "false",
      description: "",
    };

    const origFeature: LegacyFeatureInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      organization: "org_123",
      owner: "",
      defaultValue: "true",
      valueType: "boolean",
      id: "test",
      revision: {
        comment: "",
        date: new Date(),
        publishedBy: { email: "", id: "", name: "" },
        version: 8,
      },
      draft: {
        active: true,
        defaultValue: "false",
      },
    } as any;

    const expected: FeatureInterface = {
      ...omit(origFeature, ["draft", "revision"]),
      version: 8,
      legacyDraft: {
        baseVersion: 8,
        comment: "",
        dateCreated: origFeature.dateCreated,
        datePublished: null,
        dateUpdated: origFeature.dateUpdated,
        defaultValue: "false",
        featureId: "test",
        organization: "org_123",
        createdBy: null,
        publishedBy: null,
        rules: {
          dev: [rule],
          production: [rule],
        },
        status: "draft",
        version: 9,
      },
      environmentSettings: {
        dev: {
          enabled: true,
          rules: [rule],
        },
        production: {
          enabled: false,
          rules: [rule],
        },
      },
    };

    expect(
      upgradeV0Feature({
        ...origFeature,
        environments: ["dev"],
        rules: [rule],
      }),
    ).toEqual(expected);
  });

  it("doesn't overwrite new feature objects", () => {
    const origFeature: LegacyFeatureInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      organization: "",
      version: 1,
      owner: "",
      defaultValue: "true",
      valueType: "boolean",
      id: "",
      environmentSettings: {
        dev: {
          enabled: false,
          rules: [],
        },
        production: {
          enabled: true,
          rules: [
            {
              id: "fr_1234",
              type: "force",
              value: "true",
              description: "",
            },
          ],
        },
      },
    };

    expect(
      upgradeV0Feature({
        ...origFeature,
        environments: ["dev"],
        rules: [
          {
            id: "fr_123",
            type: "force",
            value: "false",
            description: "",
          },
        ],
      }),
    ).toEqual(origFeature);
  });

  it("discards drafts when nothing is changed", () => {
    const origFeature: LegacyFeatureInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      organization: "",
      owner: "",
      defaultValue: "true",
      valueType: "boolean",
      id: "",
      version: 1,
      environmentSettings: {
        dev: {
          enabled: false,
          rules: [],
        },
        production: {
          enabled: true,
          rules: [
            {
              id: "fr_1234",
              type: "force",
              value: "true",
              description: "",
            },
          ],
        },
      },
      draft: {
        active: true,
        defaultValue: "true",
        dateCreated: new Date(),
        dateUpdated: new Date(),
        rules: {
          production: [
            {
              id: "fr_1234",
              type: "force",
              value: "true",
              description: "",
            },
          ],
        },
      },
    };

    expect(upgradeV0Feature(cloneDeep(origFeature))).toEqual({
      ...origFeature,
      draft: undefined,
    });
  });

  it("stores a rule value written as a raw JSON type as its string form", () => {
    const force = (value: unknown) =>
      ({ id: "r", type: "force", value }) as unknown as FeatureRule;
    expect(upgradeFeatureRule(force(false)).value).toBe("false");
    expect(upgradeFeatureRule(force({ limit: 5 })).value).toBe('{"limit":5}');
    expect(upgradeFeatureRule(force("true")).value).toBe("true");
    expect(upgradeFeatureRule(force(undefined))).toEqual(force(undefined));
  });

  it("reads a stored null environments list as no environments", () => {
    const rule = (fields: Record<string, unknown>) =>
      ({
        id: "r",
        type: "force",
        value: "x",
        ...fields,
      }) as unknown as FeatureRule;
    expect(
      upgradeFeatureRule(rule({ allEnvironments: false, environments: null })),
    ).toEqual(rule({ allEnvironments: false, environments: [] }));
    expect(
      upgradeFeatureRule(rule({ allEnvironments: true, environments: null })),
    ).toEqual(rule({ allEnvironments: true }));
  });

  it("migrates old feature rules", () => {
    const origRule: ExperimentRule = {
      type: "experiment",
      description: "",
      hashAttribute: "id",
      id: "123",
      trackingKey: "",
      values: [
        {
          value: "a",
          weight: 0.1,
        },
        {
          value: "b",
          weight: 0.4,
        },
      ],
    };

    expect(upgradeFeatureRule(cloneDeep(origRule))).toEqual({
      ...origRule,
      coverage: 0.5,
      values: [
        {
          value: "a",
          weight: 0.2,
        },
        {
          value: "b",
          weight: 0.8,
        },
      ],
    });

    origRule.values[0].weight = 0.9;
    origRule.values[1].weight = 0.3;
    expect(upgradeFeatureRule(cloneDeep(origRule))).toEqual({
      ...origRule,
      coverage: 1,
      values: [
        {
          value: "a",
          weight: 0.75,
        },
        {
          value: "b",
          weight: 0.25,
        },
      ],
    });

    origRule.values[0].weight = 0;
    origRule.values[1].weight = 0.5;
    expect(upgradeFeatureRule(cloneDeep(origRule))).toEqual({
      ...origRule,
      coverage: 0.5,
      values: [
        {
          value: "a",
          weight: 0,
        },
        {
          value: "b",
          weight: 1,
        },
      ],
    });

    origRule.values[0].weight = 0.4;
    origRule.values[1].weight = 0.6;
    expect(upgradeFeatureRule(cloneDeep(origRule))).toEqual({
      ...origRule,
      coverage: 1,
      values: [
        {
          value: "a",
          weight: 0.4,
        },
        {
          value: "b",
          weight: 0.6,
        },
      ],
    });

    origRule.values[0].weight = 0.4;
    origRule.values[1].weight = 0.6;
    origRule.coverage = 0.5;
    expect(upgradeFeatureRule(cloneDeep(origRule))).toEqual({
      ...origRule,
    });
  });

  it("upgrades all rules", () => {
    const origRule: ExperimentRule = {
      type: "experiment",
      description: "",
      hashAttribute: "id",
      id: "123",
      trackingKey: "",
      values: [
        {
          value: "a",
          weight: 0.1,
        },
        {
          value: "b",
          weight: 0.4,
        },
      ],
    };
    const newRule = {
      ...origRule,
      coverage: 0.5,
      values: [
        {
          value: "a",
          weight: 0.2,
        },
        {
          value: "b",
          weight: 0.8,
        },
      ],
    };

    const origFeature: FeatureInterface = {
      dateCreated: new Date(),
      dateUpdated: new Date(),
      organization: "",
      owner: "",
      defaultValue: "true",
      valueType: "boolean",
      id: "",
      version: 1,
      environmentSettings: {
        prod: {
          enabled: true,
          rules: [origRule],
        },
        test: {
          enabled: true,
          rules: [origRule],
        },
      },
    };

    const newFeature = upgradeV0Feature(cloneDeep(origFeature));

    if (!newFeature.environmentSettings)
      throw new Error("newFeature.environmentSettings is undefined");
    expect(newFeature.environmentSettings["prod"].rules[0]).toEqual(newRule);
    expect(newFeature.environmentSettings["test"].rules[0]).toEqual(newRule);
  });
});

// v0 -> v2 full migration pipeline. The tests above exercise `upgradeV0Feature`
// in isolation and assert its v1 intermediate contract (legacy top-level
// `rules` redistributed into `environmentSettings[env].rules`). In production,
// that v1 intermediate is immediately flattened to the v2 unified top-level
// `rules` array by `flattenV1ToV2Rules` inside `migrateRawFeatureToV2`.
// This block composes those two steps and asserts the end-to-end "new shape"
// that callers actually see, documenting the composition the production code
// relies on. Fine-grained v1 -> v2 flattening semantics are covered in
// `test/util/flattenRules.test.ts`; see `test/models/FeatureModel.test.ts`
// for the full pipeline via `migrateRawFeatureToV2`.
describe("v0 -> v2 Feature Migration Pipeline", () => {
  // Helper: run the two stateless halves of the migration pipeline the same
  // way `migrateRawFeatureToV2` does on the v0 branch.
  const runV0ToV2 = (
    raw: LegacyFeatureInterface,
    envOrder: string[],
  ): FeatureRule[] => {
    const v1 = upgradeV0Feature(cloneDeep(raw));
    const rulesByEnv: Record<string, FeatureRule[]> = {};
    for (const [envId, envObj] of Object.entries(
      v1.environmentSettings || {},
    )) {
      rulesByEnv[envId] = (envObj?.rules || []) as FeatureRule[];
    }
    return flattenV1ToV2Rules(rulesByEnv, {
      envOrder,
      applicableEnvs: envOrder,
    });
  };

  it("collapses a v0 rule shared across all org envs to a single allEnvironments=true v2 rule", () => {
    const origRule: FeatureRule = {
      id: "fr_shared",
      type: "force",
      value: "true",
      description: "",
    };
    const origFeature: LegacyFeatureInterface = {
      dateCreated: new Date("2024-01-01"),
      dateUpdated: new Date("2024-01-01"),
      organization: "org_123",
      owner: "",
      defaultValue: "false",
      valueType: "boolean",
      id: "feat_pipeline_shared",
      environments: ["dev", "production"],
      rules: [origRule],
    } as unknown as LegacyFeatureInterface;

    const v2Rules = runV0ToV2(origFeature, ["dev", "production"]);

    expect(v2Rules).toHaveLength(1);
    expect(v2Rules[0].id).toBe("fr_shared");
    expect(v2Rules[0].allEnvironments).toBe(true);
    // Per-env scoping must be absent when allEnvironments is true.
    expect(v2Rules[0].environments).toBeUndefined();
  });

  it("scopes v0 rules to dev+production when the org has additional envs the v0 doc can't reach", () => {
    // v0 has no way to represent rules for envs other than dev/production:
    // `upgradeV0Feature` always redistributes top-level `rules` into both dev
    // and production envSettings, and `environments: []` only controls the
    // `enabled` flag. If the org has a third env (e.g. staging), the
    // flattener will correctly see the rule as scoped to {dev, production}
    // and emit it as a per-env v2 rule instead of collapsing to
    // allEnvironments=true.
    const origRule: FeatureRule = {
      id: "fr_legacy",
      type: "force",
      value: "true",
      description: "",
    };
    const origFeature: LegacyFeatureInterface = {
      dateCreated: new Date("2024-01-01"),
      dateUpdated: new Date("2024-01-01"),
      organization: "org_123",
      owner: "",
      defaultValue: "false",
      valueType: "boolean",
      id: "feat_pipeline_legacy",
      environments: ["dev", "production"],
      rules: [origRule],
    } as unknown as LegacyFeatureInterface;

    const v2Rules = runV0ToV2(origFeature, ["dev", "production", "staging"]);

    expect(v2Rules).toHaveLength(1);
    expect(v2Rules[0].id).toBe("fr_legacy");
    // Rule reaches 2 of 3 applicable envs → must NOT collapse to allEnvironments.
    expect(v2Rules[0].allEnvironments).toBe(false);
    expect(v2Rules[0].environments?.sort()).toEqual(["dev", "production"]);
  });

  it("emits an empty v2 rules array for a v0 doc with no rules", () => {
    const origFeature: LegacyFeatureInterface = {
      dateCreated: new Date("2024-01-01"),
      dateUpdated: new Date("2024-01-01"),
      organization: "org_123",
      owner: "",
      defaultValue: "false",
      valueType: "boolean",
      id: "feat_pipeline_empty",
      environments: ["dev", "production"],
      rules: [],
    } as unknown as LegacyFeatureInterface;

    const v2Rules = runV0ToV2(origFeature, ["dev", "production"]);
    expect(v2Rules).toEqual([]);
  });

  it("preserves experiment-rule upgrades (coverage backfill) through the v0 -> v2 chain", () => {
    // An old v0 experiment rule with un-normalized weights and no coverage.
    // upgradeV0Feature -> upgradeFeatureRule backfills coverage during the v1
    // step; flattenV1ToV2Rules then carries those normalized values forward.
    const origRule = {
      type: "experiment",
      description: "",
      hashAttribute: "id",
      id: "exp_rule",
      trackingKey: "",
      values: [
        { value: "a", weight: 0.1 },
        { value: "b", weight: 0.4 },
      ],
    } as unknown as FeatureRule;
    const origFeature: LegacyFeatureInterface = {
      dateCreated: new Date("2024-01-01"),
      dateUpdated: new Date("2024-01-01"),
      organization: "org_123",
      owner: "",
      defaultValue: "false",
      valueType: "string",
      id: "feat_pipeline_exp",
      environments: ["dev", "production"],
      rules: [origRule],
    } as unknown as LegacyFeatureInterface;

    const v2Rules = runV0ToV2(origFeature, ["dev", "production"]);
    expect(v2Rules).toHaveLength(1);
    const rule = v2Rules[0] as ExperimentRule;
    // upgradeFeatureRule normalizes weights to sum to 1 and sets coverage to
    // the original sum (0.5 here).
    expect(rule.coverage).toBeCloseTo(0.5);
    expect(rule.values.map((v) => v.weight)).toEqual([0.2, 0.8]);
  });
});

describe("Experiment Migration", () => {
  const exp: any = {
    trackingKey: "test",
    attributionModel: "allExposures",
    variations: [
      {
        screenshots: [],
        name: "",
      },
      {
        screenshots: [],
      },
      {
        id: "foo",
        key: "bar",
        name: "Baz",
        screenshots: [],
      },
    ],
    phases: [
      {
        phase: "main",
        variations: [
          { id: "0", status: "active" },
          { id: "1", status: "active" },
          { id: "foo", status: "active" },
        ],
      },
      {
        phase: "main",
        name: "New Name",
        variations: [
          { id: "0", status: "active" },
          { id: "1", status: "active" },
          { id: "foo", status: "active" },
        ],
      },
    ],
    uid: "1234",
  };

  const upgraded = {
    trackingKey: "test",
    hashAttribute: "",
    hashVersion: 2,
    releasedVariationId: "",
    attributionModel: "experimentDuration",
    goalMetrics: [],
    secondaryMetrics: [],
    guardrailMetrics: [],
    variations: [
      {
        id: "0",
        key: "0",
        name: "Control",
        screenshots: [],
      },
      {
        id: "1",
        key: "1",
        name: "Variation 1",
        screenshots: [],
      },
      {
        id: "foo",
        key: "bar",
        name: "Baz",
        screenshots: [],
      },
    ],
    phases: [
      {
        phase: "main",
        name: "Main",
        condition: "",
        coverage: 1,
        seed: "test",
        namespace: {
          enabled: false,
          name: "",
          range: [0, 1],
        },
        variations: [
          { id: "0", status: "active" },
          { id: "1", status: "active" },
          { id: "foo", status: "active" },
        ],
      },
      {
        phase: "main",
        name: "New Name",
        condition: "",
        coverage: 1,
        seed: "test",
        namespace: {
          enabled: false,
          name: "",
          range: [0, 1],
        },
        variations: [
          { id: "0", status: "active" },
          { id: "1", status: "active" },
          { id: "foo", status: "active" },
        ],
      },
    ],
    sequentialTestingEnabled: false,
    sequentialTestingTuningParameter:
      DEFAULT_SEQUENTIAL_TESTING_TUNING_PARAMETER,
    uid: "1234",
    shareLevel: "organization",
    decisionFrameworkSettings: {},
    overridePrecomputedUnitDimensions: false,
  };

  it("upgrades experiment objects", () => {
    expect(upgradeExperimentDoc(exp)).toEqual(upgraded);
  });
  it("upgrades stopped experiments with results", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        status: "stopped",
        results: "dnf",
      }),
    ).toEqual({
      ...upgraded,
      status: "stopped",
      results: "dnf",
    });
  });
  it("sets releasedVariationId to `0` for lost experiments", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        status: "stopped",
        results: "lost",
      }),
    ).toEqual({
      ...upgraded,
      status: "stopped",
      results: "lost",
      releasedVariationId: "0",
    });
  });
  it("sets releasedVariationId to `1` for won experiments", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        status: "stopped",
        results: "won",
      }),
    ).toEqual({
      ...upgraded,
      status: "stopped",
      results: "won",
      releasedVariationId: "1",
    });
  });
  it("Uses `winner` to set releasedVariationId", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        status: "stopped",
        results: "won",
        winner: 2,
      }),
    ).toEqual({
      ...upgraded,
      status: "stopped",
      results: "won",
      winner: 2,
      releasedVariationId: "foo",
    });
  });
  it("uses `winner` 0 (control won) for releasedVariationId, not the default 1", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        status: "stopped",
        results: "won",
        winner: 0,
      }),
    ).toEqual({
      ...upgraded,
      status: "stopped",
      results: "won",
      winner: 0,
      releasedVariationId: "0",
    });
  });
  it("Doesn't overwrite other attribution models", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        attributionModel: "firstExposure",
      }),
    ).toEqual({
      ...upgraded,
      attributionModel: "firstExposure",
    });
  });
  it("Fixes namespaces that are missing range and name", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        phases: [
          ...exp.phases.map((p: ExperimentPhase, i: number) => {
            return {
              ...p,
              namespace: i
                ? { enabled: true }
                : { enabled: true, name: "test", range: [0.1, 0.2] },
            };
          }),
        ],
      }),
    ).toEqual({
      ...upgraded,
      phases: [
        ...upgraded.phases.map((p, i) => {
          return {
            ...p,
            namespace: i
              ? { enabled: false, name: "", range: [0, 1] }
              : { enabled: true, name: "test", range: [0.1, 0.2] },
          };
        }),
      ],
    });
  });
  it("Updates metric field names", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        metrics: ["met_abc"],
        guardrails: ["met_def"],
      }),
    ).toEqual({
      ...upgraded,
      goalMetrics: ["met_abc"],
      guardrailMetrics: ["met_def"],
      // Keeps old metric fields around, but they're not used
      metrics: ["met_abc"],
      guardrails: ["met_def"],
    });
  });

  it("Does not override new metrics", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        goalMetrics: ["met_123"],
        secondaryMetrics: ["met_456"],
        guardrailMetrics: ["met_789"],
        metrics: ["met_abc"],
        guardrails: ["met_def"],
      }),
    ).toEqual({
      ...upgraded,
      goalMetrics: ["met_123"],
      secondaryMetrics: ["met_456"],
      guardrailMetrics: ["met_789"],
      // Keeps old metric fields around, but they're not used
      metrics: ["met_abc"],
      guardrails: ["met_def"],
    });
  });

  it("Populates missing phase variations from top-level variations", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        phases: exp.phases.map((p: ExperimentPhase) => {
          const phaseWithoutVariations = { ...p };
          delete phaseWithoutVariations.variations;
          return phaseWithoutVariations;
        }),
      }),
    ).toEqual({
      ...upgraded,
      phases: upgraded.phases.map((p) => ({
        ...p,
        variations: [
          { id: "0", status: "active" },
          { id: "1", status: "active" },
          { id: "foo", status: "active" },
        ],
      })),
    });
  });

  it("Only backfills phase variations when missing", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        phases: [
          {
            ...exp.phases[0],
            variations: [
              { id: "0", status: "stopped" },
              { id: "1", status: "active" },
            ],
          },
          (() => {
            const phaseWithoutVariations = { ...exp.phases[1] };
            delete phaseWithoutVariations.variations;
            return phaseWithoutVariations;
          })(),
        ],
      }),
    ).toEqual({
      ...upgraded,
      phases: [
        {
          ...upgraded.phases[0],
          variations: [
            { id: "0", status: "stopped" },
            { id: "1", status: "active" },
          ],
        },
        {
          ...upgraded.phases[1],
          variations: [
            { id: "0", status: "active" },
            { id: "1", status: "active" },
            { id: "foo", status: "active" },
          ],
        },
      ],
    });
  });

  it("overrides the Data Source's SQL dimensions for an experiment saved with its own", () => {
    const upgrade = (fields: {
      precomputedUnitDimensionIds: string[];
      overridePrecomputedUnitDimensions?: boolean;
    }) =>
      upgradeExperimentDoc({ ...exp, ...fields })
        .overridePrecomputedUnitDimensions;
    expect(upgrade({ precomputedUnitDimensionIds: ["dim_1"] })).toBe(true);
    expect(upgrade({ precomputedUnitDimensionIds: [] })).toBe(false);
    expect(
      upgrade({
        precomputedUnitDimensionIds: ["dim_1"],
        overridePrecomputedUnitDimensions: false,
      }),
    ).toBe(false);
  });

  it("drops target MDE overrides saved without a value", () => {
    expect(
      upgradeExperimentDoc({
        ...exp,
        decisionFrameworkSettings: {
          decisionCriteriaId: "dcr_1",
          decisionFrameworkMetricOverrides: [
            { id: "met_a", targetMDE: null },
            { id: "met_b" },
            { id: "met_c", targetMDE: 0.02 },
          ],
        },
      }).decisionFrameworkSettings,
    ).toEqual({
      decisionCriteriaId: "dcr_1",
      decisionFrameworkMetricOverrides: [{ id: "met_c", targetMDE: 0.02 }],
    });
  });
});

describe("Organization Migration", () => {
  // The upgrade shares nested values with its input, so a write to the input must throw
  const upgradeFrozen = (doc: OrganizationInterface) => {
    deepFreeze(doc as unknown as Record<string, unknown>);
    return upgradeOrganizationDoc(doc);
  };

  it("Upgrades old Organization objects", () => {
    const org: OrganizationInterface = {
      dateCreated: new Date(),
      id: "",
      invites: [],
      members: [],
      name: "",
      ownerEmail: "",
      url: "",
    };

    expect(
      upgradeFrozen({
        ...org,
      }),
    ).toEqual({
      ...org,
      settings: {
        attributeSchema: [
          { property: "id", datatype: "string", hashAttribute: true },
          { property: "deviceId", datatype: "string", hashAttribute: true },
          { property: "company", datatype: "string", hashAttribute: true },
          { property: "loggedIn", datatype: "boolean" },
          { property: "employee", datatype: "boolean" },
          { property: "country", datatype: "string" },
          { property: "browser", datatype: "string" },
          { property: "url", datatype: "string" },
        ],
        defaultRole: {
          role: "collaborator",
          environments: [],
          limitAccessByEnvironment: false,
        },
        statsEngine: DEFAULT_STATS_ENGINE,
        restApiBypassesReviews: true,
        stickyBucketingOnByDefault: true,
        environments: [
          {
            id: "dev",
            description: "",
            toggleOnList: true,
            isProduction: false,
          },
          {
            id: "production",
            description: "",
            toggleOnList: true,
            isProduction: true,
          },
        ],
        disablePrecomputedDimensions: false,
      },
    });
  });

  it("fills a missing isProduction from the environment id without mutating the input", () => {
    const testOrg: OrganizationInterface = {
      id: "org_test",
      name: "Test",
      ownerEmail: "test@test.com",
      url: "",
      dateCreated: new Date(),
      invites: [],
      members: [],
      settings: {
        environments: [
          { id: "staging", description: "" },
          { id: "john_dev", description: "" },
          { id: "production", description: "", isProduction: false },
        ],
      },
    };
    const result = upgradeFrozen(testOrg);
    expect(result.settings.environments).toEqual([
      { id: "staging", description: "", isProduction: false },
      { id: "john_dev", description: "", isProduction: true },
      { id: "production", description: "", isProduction: false },
    ]);
    expect(testOrg.settings?.environments?.[0]).toEqual({
      id: "staging",
      description: "",
    });
  });

  it("keeps the environments array when every isProduction is already set", () => {
    const environments = [
      { id: "dev", description: "", isProduction: false },
      { id: "production", description: "", isProduction: true },
    ];
    const testOrg: OrganizationInterface = {
      id: "org_test",
      name: "Test",
      ownerEmail: "test@test.com",
      url: "",
      dateCreated: new Date(),
      invites: [],
      members: [],
      settings: { environments },
    };
    const result = upgradeFrozen(testOrg);
    expect(result.settings.environments).toBe(environments);
  });

  it("copies only the parts it upgrades and leaves the given document unchanged", () => {
    const testOrg: OrganizationInterface = {
      id: "org_test",
      name: "Test",
      ownerEmail: "test@test.com",
      url: "",
      dateCreated: new Date(0),
      invites: [],
      members: [
        {
          id: "u_1",
          role: "designer",
          dateCreated: new Date(0),
          limitAccessByEnvironment: false,
          environments: [],
        },
        {
          id: "u_2",
          role: "admin",
          dateCreated: new Date(0),
          limitAccessByEnvironment: false,
          environments: [],
        },
      ] as OrganizationInterface["members"],
      settings: {
        implementationTypes: ["visual"],
        requireReviews: true,
        postStratificationDisabled: true,
        disablePrecomputedDimensions: true,
        namespaces: [{ name: "ns1", description: "", status: "active" }],
        metricDefaults: {
          priorSettings: {
            override: false,
            proper: true,
            mean: 0,
            stddev: -1,
          },
        },
      } as OrganizationInterface["settings"],
    };
    const snapshot = cloneDeep(testOrg);

    const result = upgradeFrozen(testOrg);

    expect(testOrg).toStrictEqual(snapshot);
    expect(result.members[0].role).toBe("collaborator");
    expect(result.members[1]).toBe(testOrg.members[1]);
    expect(result.settings.implementationTypes).toBeUndefined();
    expect(result.settings.postStratificationEnabled).toBe(false);
    expect(result.settings.postStratificationDisabled).toBeUndefined();
    expect(result.settings.disablePrecomputedDimensions).toBe(true);
    expect(Array.isArray(result.settings.requireReviews)).toBe(true);
    expect(result.settings.namespaces?.[0]).toMatchObject({
      label: "ns1",
      seed: "ns1",
      format: "legacy",
    });
    expect(result.settings.metricDefaults?.priorSettings?.stddev).toBe(
      DEFAULT_PROPER_PRIOR_STDDEV,
    );
  });

  it("backfills restApiBypassesReviews=true for orgs missing the setting", () => {
    const testOrg: OrganizationInterface = {
      id: "org_test",
      name: "Test",
      ownerEmail: "test@test.com",
      url: "",
      dateCreated: new Date(),
      invites: [],
      members: [],
      settings: {},
    };
    const result = upgradeFrozen(testOrg);
    expect(result.settings.restApiBypassesReviews).toBe(true);
  });

  it("preserves restApiBypassesReviews=false when explicitly set", () => {
    const testOrg: OrganizationInterface = {
      id: "org_test",
      name: "Test",
      ownerEmail: "test@test.com",
      url: "",
      dateCreated: new Date(),
      invites: [],
      members: [],
      settings: { restApiBypassesReviews: false },
    };
    const result = upgradeFrozen(testOrg);
    expect(result.settings.restApiBypassesReviews).toBe(false);
  });

  it("new orgs with restApiBypassesReviews=false set at creation are not backfilled to true", () => {
    // Simulates an org created after the field was introduced — it has false stored
    // in the DB and the migration must not overwrite it.
    const testOrg: OrganizationInterface = {
      id: "org_new",
      name: "New Org",
      ownerEmail: "owner@test.com",
      url: "",
      dateCreated: new Date(),
      invites: [],
      members: [],
      settings: { restApiBypassesReviews: false },
    };
    const result = upgradeFrozen(testOrg);
    expect(result.settings.restApiBypassesReviews).toBe(false);
  });

  it("defaults stickyBucketingOnByDefault to true for orgs that predate the setting", () => {
    const testOrg: OrganizationInterface = {
      id: "org_test",
      name: "Test",
      ownerEmail: "test@test.com",
      url: "",
      dateCreated: new Date(),
      invites: [],
      members: [],
      settings: {},
    };
    const result = upgradeFrozen(testOrg);
    expect(result.settings.stickyBucketingOnByDefault).toBe(true);
  });

  it("preserves an explicit stickyBucketingOnByDefault=false (per-experiment opt-in)", () => {
    const testOrg: OrganizationInterface = {
      id: "org_test",
      name: "Test",
      ownerEmail: "test@test.com",
      url: "",
      dateCreated: new Date(),
      invites: [],
      members: [],
      settings: {
        useStickyBucketing: true,
        stickyBucketingOnByDefault: false,
      },
    };
    const result = upgradeFrozen(testOrg);
    expect(result.settings.stickyBucketingOnByDefault).toBe(false);
  });

  it("preserves an explicit stickyBucketingOnByDefault=true", () => {
    const testOrg: OrganizationInterface = {
      id: "org_test",
      name: "Test",
      ownerEmail: "test@test.com",
      url: "",
      dateCreated: new Date(),
      invites: [],
      members: [],
      settings: {
        useStickyBucketing: true,
        stickyBucketingOnByDefault: true,
      },
    };
    const result = upgradeFrozen(testOrg);
    expect(result.settings.stickyBucketingOnByDefault).toBe(true);
  });

  it("migrate approval flow settings", () => {
    const testOrg: OrganizationInterface = {
      id: "org_sktwi1id9l7z9xkjb",
      name: "Test Org",
      ownerEmail: "test@test.com",
      url: "https://test.com",
      dateCreated: new Date(),
      invites: [],
      members: [],
      settings: {
        requireReviews: true,
      },
    };
    const org = upgradeFrozen(testOrg);
    expect(org).toEqual({
      ...org,
      settings: {
        ...org.settings,
        requireReviews: [
          {
            environments: [],
            projects: [],
            requireReviewOn: true,
            resetReviewOnChange: false,
          },
        ],
      },
    });
  });
});

describe("Snapshot Migration", () => {
  it("upgrades legacy snapshot instances", () => {
    const results: ExperimentReportResultDimension[] = [
      {
        name: "foo",
        srm: 0.5,
        variations: [
          {
            users: 100,
            metrics: {
              met_abc: {
                cr: 0.5,
                users: 100,
                value: 50,
              },
            },
          },
          {
            users: 100,
            metrics: {
              met_abc: {
                cr: 0.6,
                users: 100,
                value: 60,
              },
            },
          },
        ],
      },
    ];

    const queries: Queries = [
      {
        name: "foo",
        query: "select foo",
        status: "succeeded",
      },
    ];

    const now = new Date();

    const initial: Partial<LegacyExperimentSnapshotInterface> = {
      id: "snp_abc123",
      organization: "org_123",
      experiment: "exp_123",
      phase: 1,
      dateCreated: now,
      runStarted: now,
      manual: false,
      queries: queries,
      dimension: "pre:date",
      unknownVariations: ["3"],
      multipleExposures: 5,
      hasCorrectedStats: true,
      results: results,
      hasRawQueries: true,
      queryFilter: "foo = 1",
      segment: "seg_123",
      activationMetric: "met_123",
      skipPartialData: false,
      statsEngine: "bayesian",
    };

    const result: ExperimentSnapshotInterface = {
      id: "snp_abc123",
      organization: "org_123",
      experiment: "exp_123",
      phase: 1,
      dateCreated: now,
      runStarted: now,
      queries: queries,
      dimension: "pre:date",
      unknownVariations: ["3"],
      multipleExposures: 5,
      analyses: [
        {
          analysisKey: expect.any(String),
          dateCreated: now,
          results: results,
          status: "success",
          settings: {
            differenceType: "relative",
            dimensions: ["pre:date"],
            statsEngine: "bayesian",
            pValueCorrection: null,
            regressionAdjusted: false,
            sequentialTesting: false,
            sequentialTestingTuningParameter: 5000,
            numGoalMetrics: 1,
            numGuardrailMetrics: 0,
          },
        },
      ],
      settings: {
        queryFilter: "foo = 1",
        activationMetric: "met_123",
        attributionModel: "firstExposure",
        datasourceId: "",
        dimensions: [
          {
            id: "pre:date",
          },
        ],
        endDate: now,
        experimentId: "",
        exposureQueryId: "",
        goalMetrics: ["met_abc"],
        secondaryMetrics: [],
        guardrailMetrics: [],
        manual: false,
        metricSettings: [
          {
            id: "met_abc",
            computedSettings: {
              windowSettings: {
                type: "conversion",
                windowUnit: "hours",
                windowValue: 72,
                delayUnit: "hours",
                delayValue: 0,
              },
              regressionAdjustmentDays: 0,
              regressionAdjustmentEnabled: false,
              regressionAdjustmentAvailable: false,
              regressionAdjustmentReason: "",
              properPrior: false,
              properPriorMean: 0,
              properPriorStdDev: DEFAULT_PROPER_PRIOR_STDDEV,
            },
          },
          {
            id: "met_123",
            computedSettings: {
              windowSettings: {
                type: "conversion",
                windowUnit: "hours",
                windowValue: 72,
                delayUnit: "hours",
                delayValue: 0,
              },
              regressionAdjustmentDays: 0,
              regressionAdjustmentEnabled: false,
              regressionAdjustmentAvailable: false,
              regressionAdjustmentReason: "",
              properPrior: false,
              properPriorMean: 0,
              properPriorStdDev: DEFAULT_PROPER_PRIOR_STDDEV,
            },
          },
        ],
        defaultMetricPriorSettings: {
          override: false,
          proper: false,
          mean: 0,
          stddev: DEFAULT_PROPER_PRIOR_STDDEV,
        },
        regressionAdjustmentEnabled: false,
        segment: "seg_123",
        skipPartialData: false,
        startDate: now,
        variations: [
          { id: "0", weight: 0 },
          { id: "1", weight: 0 },
        ],
      },
      status: "success",
    };

    expect(
      migrateSnapshot(initial as LegacyExperimentSnapshotInterface),
    ).toEqual(result);
  });

  it("migrates mixpanel snapshots", () => {
    const now = new Date();

    const initial: Partial<LegacyExperimentSnapshotInterface> = {
      id: "snp_abc123",
      organization: "org_123",
      experiment: "exp_123",
      phase: 1,
      dateCreated: now,
      runStarted: now,
      manual: false,
      query: "foo",
      queryLanguage: "javascript",
      dimension: "",
      hasRawQueries: true,
    };

    const result: ExperimentSnapshotInterface = {
      id: "snp_abc123",
      organization: "org_123",
      experiment: "exp_123",
      phase: 1,
      dateCreated: now,
      runStarted: now,
      queries: [],
      dimension: "",
      unknownVariations: [],
      multipleExposures: 0,
      analyses: [],
      settings: {
        queryFilter: "",
        activationMetric: null,
        attributionModel: "firstExposure",
        datasourceId: "",
        dimensions: [],
        endDate: now,
        experimentId: "",
        exposureQueryId: "",
        goalMetrics: [],
        secondaryMetrics: [],
        guardrailMetrics: [],
        manual: false,
        metricSettings: [],
        regressionAdjustmentEnabled: false,
        segment: "",
        skipPartialData: false,
        startDate: now,
        variations: [],
        defaultMetricPriorSettings: {
          override: false,
          proper: false,
          mean: 0,
          stddev: DEFAULT_PROPER_PRIOR_STDDEV,
        },
      },
      status: "running",
    };

    expect(
      migrateSnapshot(initial as LegacyExperimentSnapshotInterface),
    ).toEqual(result);

    initial.error = "foo";
    result.error = "foo";
    result.status = "error";
    expect(
      migrateSnapshot(initial as LegacyExperimentSnapshotInterface),
    ).toEqual(result);
  });

  it("migrates manual snapshots", () => {
    const now = new Date();

    const results: ExperimentReportResultDimension[] = [
      {
        name: "foo",
        srm: 0.5,
        variations: [
          {
            users: 100,
            metrics: {
              met_abc: {
                cr: 0.5,
                users: 100,
                value: 50,
              },
            },
          },
          {
            users: 100,
            metrics: {
              met_abc: {
                cr: 0.6,
                users: 100,
                value: 60,
              },
            },
          },
        ],
      },
    ];

    const initial: Partial<LegacyExperimentSnapshotInterface> = {
      id: "snp_abc123",
      organization: "org_123",
      experiment: "exp_123",
      phase: 1,
      dateCreated: now,
      manual: true,
      results,
    };

    const result: ExperimentSnapshotInterface = {
      id: "snp_abc123",
      organization: "org_123",
      experiment: "exp_123",
      phase: 1,
      dateCreated: now,
      runStarted: null,
      queries: [],
      dimension: "",
      unknownVariations: [],
      multipleExposures: 0,
      analyses: [
        {
          analysisKey: expect.any(String),
          dateCreated: now,
          results,
          settings: {
            differenceType: "relative",
            dimensions: [],
            statsEngine: "bayesian",
            pValueCorrection: null,
            regressionAdjusted: false,
            sequentialTesting: false,
            sequentialTestingTuningParameter: 5000,
            numGoalMetrics: 1,
            numGuardrailMetrics: 0,
          },
          status: "success",
        },
      ],
      settings: {
        queryFilter: "",
        activationMetric: null,
        attributionModel: "firstExposure",
        datasourceId: "",
        dimensions: [],
        endDate: now,
        experimentId: "",
        exposureQueryId: "",
        goalMetrics: ["met_abc"],
        secondaryMetrics: [],
        guardrailMetrics: [],
        manual: true,
        metricSettings: [
          {
            id: "met_abc",
            computedSettings: {
              windowSettings: {
                type: "conversion",
                windowUnit: "hours",
                windowValue: 72,
                delayUnit: "hours",
                delayValue: 0,
              },
              regressionAdjustmentDays: 0,
              regressionAdjustmentEnabled: false,
              regressionAdjustmentAvailable: false,
              regressionAdjustmentReason: "",
              properPrior: false,
              properPriorMean: 0,
              properPriorStdDev: DEFAULT_PROPER_PRIOR_STDDEV,
            },
          },
        ],
        defaultMetricPriorSettings: {
          override: false,
          proper: false,
          mean: 0,
          stddev: DEFAULT_PROPER_PRIOR_STDDEV,
        },
        regressionAdjustmentEnabled: false,
        segment: "",
        skipPartialData: false,
        startDate: now,
        variations: [
          { id: "0", weight: 0 },
          { id: "1", weight: 0 },
        ],
      },
      status: "success",
    };

    expect(
      migrateSnapshot(initial as LegacyExperimentSnapshotInterface),
    ).toEqual(result);
  });

  describe("chunkedAnalysesMeta migration", () => {
    const now = new Date();
    const entryA = {
      dimensions: [{ name: "", srm: 0.95, variationUsers: [100, 100] }],
    };
    const entryB = {
      dimensions: [{ name: "foo", srm: 1, variationUsers: [50, 50] }],
    };

    function buildSnapshot(
      chunkedAnalysesMeta: unknown,
      analyses: unknown[],
    ): LegacyExperimentSnapshotInterface {
      return {
        id: "snp_meta_1",
        organization: "org_1",
        experiment: "exp_1",
        phase: 0,
        dateCreated: now,
        runStarted: now,
        queries: [],
        dimension: "",
        unknownVariations: [],
        multipleExposures: 0,
        hasChunkedAnalyses: true,
        chunkedAnalysesMeta,
        analyses,
        settings: {
          queryFilter: "",
          activationMetric: null,
          attributionModel: "firstExposure",
          datasourceId: "",
          dimensions: [],
          endDate: now,
          experimentId: "",
          exposureQueryId: "",
          goalMetrics: [],
          secondaryMetrics: [],
          guardrailMetrics: [],
          manual: false,
          metricSettings: [],
          regressionAdjustmentEnabled: false,
          segment: "",
          skipPartialData: false,
          startDate: now,
          variations: [],
          defaultMetricPriorSettings: {
            override: false,
            proper: false,
            mean: 0,
            stddev: DEFAULT_PROPER_PRIOR_STDDEV,
          },
        },
        status: "success",
      } as unknown as LegacyExperimentSnapshotInterface;
    }

    it("converts array-shaped meta to a record keyed by each analysis's analysisKey", () => {
      const initial = buildSnapshot(
        [entryA, entryB],
        [
          { dateCreated: now, status: "success", settings: {}, results: [] },
          { dateCreated: now, status: "success", settings: {}, results: [] },
        ],
      );

      const migrated = migrateSnapshot(initial);

      const keys = migrated.analyses.map((a) => a.analysisKey);
      expect(keys).toHaveLength(2);
      expect(keys[0]).toEqual(expect.any(String));
      expect(keys[1]).toEqual(expect.any(String));
      expect(keys[0]).not.toEqual(keys[1]);
      expect(migrated.chunkedAnalysesMeta).toEqual({
        [keys[0]]: entryA,
        [keys[1]]: entryB,
      });
    });

    it("preserves pre-existing analysisKey values when converting", () => {
      const initial = buildSnapshot(
        [entryA, entryB],
        [
          {
            analysisKey: "an_preset_a",
            dateCreated: now,
            status: "success",
            settings: {},
            results: [],
          },
          {
            analysisKey: "an_preset_b",
            dateCreated: now,
            status: "success",
            settings: {},
            results: [],
          },
        ],
      );

      const migrated = migrateSnapshot(initial);

      expect(migrated.analyses.map((a) => a.analysisKey)).toEqual([
        "an_preset_a",
        "an_preset_b",
      ]);
      expect(migrated.chunkedAnalysesMeta).toEqual({
        an_preset_a: entryA,
        an_preset_b: entryB,
      });
    });

    it("leaves record-shaped meta untouched (idempotent)", () => {
      const record = { an_a: entryA, an_b: entryB };
      const initial = buildSnapshot(record, [
        {
          analysisKey: "an_a",
          dateCreated: now,
          status: "success",
          settings: {},
          results: [],
        },
        {
          analysisKey: "an_b",
          dateCreated: now,
          status: "success",
          settings: {},
          results: [],
        },
      ]);

      const migrated = migrateSnapshot(initial);

      expect(migrated.chunkedAnalysesMeta).toEqual(record);
    });

    it("converts an empty array to an empty record", () => {
      const initial = buildSnapshot(
        [],
        [
          {
            analysisKey: "an_a",
            dateCreated: now,
            status: "success",
            settings: {},
            results: [],
          },
        ],
      );

      const migrated = migrateSnapshot(initial);

      expect(migrated.chunkedAnalysesMeta).toEqual({});
    });

    it("converts numeric-string-keyed meta (Mongoose Map-of-array shape) to a record keyed by analysisKey", () => {
      // When Mongoose reads a BSON array into a Map-typed schema field,
      // toJSON() produces a POJO with stringified numeric keys rather
      // than an Array. The migration must still recognize this as legacy.
      const initial = buildSnapshot({ "0": entryA, "1": entryB }, [
        { dateCreated: now, status: "success", settings: {}, results: [] },
        { dateCreated: now, status: "success", settings: {}, results: [] },
      ]);

      const migrated = migrateSnapshot(initial);

      const keys = migrated.analyses.map((a) => a.analysisKey);
      expect(keys).toHaveLength(2);
      expect(keys[0]).not.toEqual(keys[1]);
      expect(migrated.chunkedAnalysesMeta).toEqual({
        [keys[0]]: entryA,
        [keys[1]]: entryB,
      });
    });

    it("sorts numeric-string keys numerically before position mapping", () => {
      // Integer-indexed property keys always enumerate in ascending numeric
      // order per ECMA-262 §7.3.22 (OrdinaryOwnPropertyKeys) — not insertion
      // order — so `Object.values` on a record with keys "0".."11" returns
      // values positioned for index 0..11. Pin this invariant across a
      // multi-digit range to catch any future code that relies on insertion
      // order instead.
      const entries: Record<string, typeof entryA> = {};
      for (let i = 0; i < 12; i++) {
        entries[String(i)] = {
          dimensions: [
            { name: `dim${i}`, srm: 0.9, variationUsers: [100, 100] },
          ],
        };
      }
      const analyses = Array.from({ length: 12 }, () => ({
        dateCreated: now,
        status: "success",
        settings: {},
        results: [],
      }));
      const initial = buildSnapshot(entries, analyses);

      const migrated = migrateSnapshot(initial);

      const keys = migrated.analyses.map((a) => a.analysisKey);
      expect(migrated.chunkedAnalysesMeta[keys[10]]?.dimensions[0].name).toBe(
        "dim10",
      );
      expect(migrated.chunkedAnalysesMeta[keys[11]]?.dimensions[0].name).toBe(
        "dim11",
      );
    });
  });
});

describe("Report Migration", () => {
  const baseLegacyReport: LegacyReportInterface = {
    type: "experiment",
    id: "",
    dateCreated: new Date(),
    dateUpdated: new Date(),
    organization: "",
    title: "",
    description: "",
    runStarted: null,
    queries: [],
    args: {
      trackingKey: "",
      datasource: "",
      exposureQueryId: "",
      startDate: new Date(),
      variations: [],
      metrics: [],
    },
  };

  it("migrates attribution model", () => {
    const report = {
      ...baseLegacyReport,
      args: {
        ...baseLegacyReport.args,
        attributionModel: "allExposures",
      },
    };

    expect(migrateExperimentReport(report)).toEqual({
      ...report,
      args: {
        ...omit(report.args, "metrics"),
        attributionModel: "experimentDuration",
        goalMetrics: [],
        secondaryMetrics: [],
        guardrailMetrics: [],
        decisionFrameworkSettings: {},
      },
    });
  });

  it("migrates metrics and guardrails", () => {
    const report = {
      ...baseLegacyReport,
      args: {
        ...baseLegacyReport.args,
        metrics: ["met_123"],
        guardrails: ["met_456"],
      },
    };

    expect(migrateExperimentReport(report)).toEqual({
      ...report,
      args: {
        ...omit(report.args, "metrics", "guardrails"),
        goalMetrics: ["met_123"],
        guardrailMetrics: ["met_456"],
        secondaryMetrics: [],
        decisionFrameworkSettings: {},
      },
    });
  });

  it("does not migrate metrics and guardrails if new fields present", () => {
    const report = {
      ...baseLegacyReport,
      args: {
        ...baseLegacyReport.args,
        metrics: ["met_123"],
        guardrails: ["met_456"],
        goalMetrics: ["met_abc"],
        secondaryMetrics: ["met_def"],
        guardrailMetrics: [],
        decisionFrameworkSettings: {},
      },
    };

    expect(migrateExperimentReport(report)).toEqual({
      ...report,
      args: {
        ...omit(report.args, "metrics", "guardrails"),
        goalMetrics: ["met_abc"],
        secondaryMetrics: ["met_def"],
        guardrailMetrics: [],
        decisionFrameworkSettings: {},
      },
    });
  });

  it("migrates metricRegressionAdjustmentStatuses", () => {
    const report: LegacyReportInterface = {
      ...baseLegacyReport,
      args: {
        ...baseLegacyReport.args,
        metricRegressionAdjustmentStatuses: [
          {
            metric: "met_123",
            regressionAdjustmentEnabled: true,
            regressionAdjustmentAvailable: true,
            regressionAdjustmentDays: 14,
            reason: "foo",
          },
        ],
      },
    };

    expect(migrateExperimentReport(report)).toEqual({
      ...report,
      args: {
        ...omit(report.args, "metrics", "metricRegressionAdjustmentStatuses"),
        settingsForSnapshotMetrics: [
          {
            metric: "met_123",
            regressionAdjustmentEnabled: true,
            regressionAdjustmentAvailable: true,
            regressionAdjustmentDays: 14,
            regressionAdjustmentReason: "foo",
            properPrior: false,
            properPriorMean: 0,
            properPriorStdDev: DEFAULT_PROPER_PRIOR_STDDEV,
          },
        ],
        goalMetrics: [],
        secondaryMetrics: [],
        guardrailMetrics: [],
        decisionFrameworkSettings: {},
      },
    });
  });
});

describe("saved group migrations", () => {
  const baseSavedGroup: LegacySavedGroupInterface = {
    id: "grp_123",
    organization: "org_123",
    groupName: "test",
    owner: "user_123",
    dateCreated: new Date(),
    dateUpdated: new Date(),
  };

  it("migrates old saved groups without source", () => {
    expect(
      SavedGroupModel.migrateSavedGroup({
        ...baseSavedGroup,
        attributeKey: "foo",
        values: ["a", "b"],
      }),
    ).toEqual({
      ...baseSavedGroup,
      attributeKey: "foo",
      values: ["a", "b"],
      type: "list",
    });
  });

  it("migrates saved groups with source=inline", () => {
    expect(
      SavedGroupModel.migrateSavedGroup({
        ...baseSavedGroup,
        attributeKey: "foo",
        values: ["a", "b"],
        source: "inline",
      }),
    ).toEqual({
      ...baseSavedGroup,
      attributeKey: "foo",
      values: ["a", "b"],
      type: "list",
    });
  });

  it("migrates saved groups with source=runtime", () => {
    expect(
      SavedGroupModel.migrateSavedGroup({
        ...baseSavedGroup,
        attributeKey: "foo",
        values: [],
        source: "runtime",
      }),
    ).toEqual({
      ...baseSavedGroup,
      attributeKey: "foo",
      values: [],
      type: "condition",
      condition: JSON.stringify({ $groups: { $elemMatch: { $eq: "foo" } } }),
    });
  });

  it("does not synthesize a runtime condition when the read omitted condition", () => {
    expect(
      SavedGroupModel.migrateSavedGroup(
        {
          ...baseSavedGroup,
          attributeKey: "foo",
          values: [],
          source: "runtime",
        },
        { conditionOmitted: true },
      ),
    ).toEqual({
      ...baseSavedGroup,
      attributeKey: "foo",
      values: [],
      type: "condition",
    });
  });

  it("does not migrate saved groups that already have type=list", () => {
    expect(
      SavedGroupModel.migrateSavedGroup({
        ...baseSavedGroup,
        attributeKey: "foo",
        values: ["a", "b"],
        source: "inline",
        type: "list",
      }),
    ).toEqual({
      ...baseSavedGroup,
      attributeKey: "foo",
      values: ["a", "b"],
      type: "list",
    });
  });

  it("does not migrate saved groups that already have type=condition", () => {
    expect(
      SavedGroupModel.migrateSavedGroup({
        ...baseSavedGroup,
        attributeKey: "foo",
        values: [],
        source: "runtime",
        type: "condition",
        condition: JSON.stringify({ id: { $eq: "123" } }),
      }),
    ).toEqual({
      ...baseSavedGroup,
      attributeKey: "foo",
      values: [],
      type: "condition",
      condition: JSON.stringify({ id: { $eq: "123" } }),
    });
  });
});

// Documents written before `schemaType`/`simple` existed hold a three-key
// jsonSchema that means exactly what the five-key one means. Both the feature
// read and the revision read normalize through this, so an untouched schema
// never surfaces as an edit.
describe("normalizeJsonSchemaDef", () => {
  const legacy = {
    schema: "",
    date: new Date("2024-02-26T04:27:49.018Z"),
    enabled: false,
  };

  it("backfills the keys that postdate the oldest documents", () => {
    expect(normalizeJsonSchemaDef(legacy)).toEqual({
      ...legacy,
      schemaType: "schema",
      simple: { type: "object", fields: [] },
    });
  });

  it("gives a legacy and an already-backfilled document the same spelling", () => {
    const backfilled = {
      ...legacy,
      schemaType: "schema" as const,
      simple: { type: "object" as const, fields: [] },
    };
    expect(normalizeJsonSchemaDef(legacy)).toEqual(
      normalizeJsonSchemaDef(backfilled),
    );
  });

  it("leaves a configured schema alone", () => {
    const configured = {
      schemaType: "simple" as const,
      schema: '{"type":"object"}',
      simple: {
        type: "object" as const,
        fields: [{ key: "a", type: "string" }],
      },
      date: legacy.date,
      enabled: true,
    };
    expect(normalizeJsonSchemaDef(configured)).toEqual(configured);
  });

  it("does not mutate its input", () => {
    const input = { ...legacy };
    normalizeJsonSchemaDef(input);
    expect(input).toEqual(legacy);
  });
});

describe("pinLegacyRolloutSeeds", () => {
  const rollout = (over: Partial<FeatureRule> = {}) =>
    ({
      id: "fr_rule",
      type: "rollout",
      value: "true",
      coverage: 0.5,
      hashAttribute: "id",
      ...over,
    }) as FeatureRule;

  it("pins a seedless rollout rule to the feature id", () => {
    const [pinned] = pinLegacyRolloutSeeds([rollout()], "feat_1");
    expect((pinned as { seed?: string }).seed).toBe("feat_1");
  });

  it("leaves an explicitly-seeded rollout rule untouched", () => {
    const [pinned] = pinLegacyRolloutSeeds(
      [rollout({ seed: "fr_rule" })],
      "feat_1",
    );
    // An existing seed (rule.id default or a custom seed) is never rewritten.
    expect((pinned as { seed?: string }).seed).toBe("fr_rule");
  });

  it("does not touch non-rollout rules", () => {
    const force = { id: "fr_f", type: "force", value: "true" } as FeatureRule;
    const safe = {
      id: "fr_s",
      type: "safe-rollout",
      safeRolloutId: "sr_1",
    } as unknown as FeatureRule;
    const [pForce, pSafe] = pinLegacyRolloutSeeds([force, safe], "feat_1");
    expect(pForce).not.toHaveProperty("seed");
    // Safe rollouts carry their own random seed and are never pinned.
    expect((pSafe as { seed?: string }).seed).toBeUndefined();
  });

  it("does not mutate the input rule objects", () => {
    const input = rollout();
    pinLegacyRolloutSeeds([input], "feat_1");
    expect((input as { seed?: string }).seed).toBeUndefined();
  });

  it("tolerates sparse null array entries", () => {
    const rules = [null, rollout()] as unknown as FeatureRule[];
    const out = pinLegacyRolloutSeeds(rules, "feat_1");
    expect(out[0]).toBeNull();
    expect((out[1] as { seed?: string }).seed).toBe("feat_1");
  });
});

describe("Funnel Step Migration (factTable → factTableId)", () => {
  const legacyStep = (factTable: string) => ({
    name: "Step 1",
    factTable,
    rowFilters: [],
    optional: false,
  });

  const migratedStep = (factTableId: string) => ({
    name: "Step 1",
    factTableId,
    rowFilters: [],
    optional: false,
  });

  describe("AnalyticsExplorationModel.migrateFunnelSteps", () => {
    it("renames factTable to factTableId", () => {
      const steps = [legacyStep("orders"), legacyStep("visits")];
      const result = AnalyticsExplorationModel.migrateFunnelSteps(steps);
      expect(result).toEqual([migratedStep("orders"), migratedStep("visits")]);
    });

    it("passes through steps that already have factTableId", () => {
      const steps = [migratedStep("orders")];
      const result = AnalyticsExplorationModel.migrateFunnelSteps(
        steps as Record<string, unknown>[],
      );
      expect(result).toEqual([migratedStep("orders")]);
    });

    it("handles a mix of legacy and migrated steps", () => {
      const steps = [legacyStep("orders"), migratedStep("visits")];
      const result = AnalyticsExplorationModel.migrateFunnelSteps(steps);
      expect(result).toEqual([migratedStep("orders"), migratedStep("visits")]);
    });
  });

  describe("migrateBlock (funnel-exploration)", () => {
    it("renames factTable to factTableId on funnel steps", () => {
      const block = {
        type: "funnel-exploration" as const,
        title: "My funnel",
        explorerAnalysisId: "ae_1",
        config: {
          type: "funnel" as const,
          datasource: "ds_1",
          chartType: "bar" as const,
          dimensions: [],
          dateRange: {
            predefined: "last7Days" as const,
            startDate: null,
            endDate: null,
            lookbackValue: null,
            lookbackUnit: null,
          },
          dataset: {
            type: "funnel" as const,
            unit: "user_id",
            steps: [legacyStep("orders"), legacyStep("visits")],
          },
        },
      };
      expect(migrateBlock(block)).toMatchObject({
        config: {
          dataset: {
            steps: [migratedStep("orders"), migratedStep("visits")],
          },
        },
      });
    });

    it("passes through blocks that already have factTableId", () => {
      const block = {
        type: "funnel-exploration" as const,
        title: "My funnel",
        explorerAnalysisId: "ae_1",
        config: {
          type: "funnel" as const,
          datasource: "ds_1",
          chartType: "bar" as const,
          dimensions: [],
          dateRange: {
            predefined: "last7Days" as const,
            startDate: null,
            endDate: null,
            lookbackValue: null,
            lookbackUnit: null,
          },
          dataset: {
            type: "funnel" as const,
            unit: "user_id",
            steps: [migratedStep("orders")],
          },
        },
      };
      expect(migrateBlock(block)).toMatchObject({
        config: {
          dataset: {
            steps: [migratedStep("orders")],
          },
        },
      });
    });
  });
});
