// Always max to 200 metrics per query
export const MAX_METRICS_PER_QUERY = 200;

// Columns a metrics query spends before its metrics: up to 100 dimensions
// (overkill, but also adds in buffer) + 1 for variation + 2 for users and count.
export const BASE_COLUMNS_PER_QUERY = 103;

export const MAX_ROWS_UNIT_AGGREGATE_QUERY = 3000;

export const MAX_ROWS_CLUSTER_UNITS_QUERY = 20;

export const N_STAR_VALUES = [
  100, 200, 400, 800, 1600, 3200, 6400, 12800, 25600, 51200, 102400, 204800,
  409600, 819200, 1638400, 3276800, 6553600, 13107200, 26214400, 52428800,
];

// Base columns
export const BASE_METRIC_FLOAT_COLS = ["main_sum", "main_sum_squares"];

export const RATIO_METRIC_FLOAT_COLS = [
  "denominator_sum",
  "denominator_sum_squares",
  "main_denominator_sum_product",
];

// CUPED columns
export const BASE_METRIC_CUPED_FLOAT_COLS = [
  "covariate_sum",
  "covariate_sum_squares",
  "main_covariate_sum_product",
];

export const RATIO_METRIC_CUPED_FLOAT_COLS = [
  "denominator_pre_sum",
  "denominator_pre_sum_squares",
  "main_post_denominator_pre_sum_product",
  "main_pre_denominator_post_sum_product",
  "main_pre_denominator_pre_sum_product",
  "denominator_post_denominator_pre_sum_product",
];

export const BASE_METRIC_FLOAT_COLS_UNCAPPED = BASE_METRIC_FLOAT_COLS.map(
  (col) => col + "_uncapped",
);

export const RATIO_METRIC_FLOAT_COLS_UNCAPPED = RATIO_METRIC_FLOAT_COLS.map(
  (col) => col + "_uncapped",
);

export const BASE_METRIC_CUPED_FLOAT_COLS_UNCAPPED =
  BASE_METRIC_CUPED_FLOAT_COLS.map((col) => col + "_uncapped");

export const RATIO_METRIC_CUPED_FLOAT_COLS_UNCAPPED =
  RATIO_METRIC_CUPED_FLOAT_COLS.map((col) => col + "_uncapped");

export const BANDIT_CUPED_FLOAT_COLS = ["theta"];

// A switchback metric emits one of these blocks, never both.
export const SWITCHBACK_MEAN_ESTIMATOR_FLOAT_COLS = [
  "control_mean",
  "treatment_mean",
  "effect",
  "control_mean_cov",
  "treatment_mean_cov",
  "effect_cov",
  "control_treatment_cov",
  "effect_control_mean_cov",
  "treatment_effect_cov",
];

export const SWITCHBACK_RATIO_ESTIMATOR_FLOAT_COLS = [
  "numerator_control_mean",
  "numerator_treatment_mean",
  "numerator_effect",
  "denominator_control_mean",
  "denominator_treatment_mean",
  "denominator_effect",
  "numerator_control_mean_cov",
  "numerator_effect_cov",
  "denominator_control_mean_cov",
  "denominator_effect_cov",
  "numerator_effect_numerator_control_mean_cov",
  "numerator_control_mean_denominator_control_mean_cov",
  "numerator_control_mean_denominator_effect_cov",
  "numerator_effect_denominator_control_mean_cov",
  "numerator_effect_denominator_effect_cov",
  "denominator_effect_denominator_control_mean_cov",
];

export const SWITCHBACK_METRIC_ESTIMATOR_FLOAT_COLS = [
  ...SWITCHBACK_MEAN_ESTIMATOR_FLOAT_COLS,
  ...SWITCHBACK_RATIO_ESTIMATOR_FLOAT_COLS,
];

export const SWITCHBACK_METRIC_FLOAT_COLS = [
  "n_clusters",
  "n_periods",
  ...SWITCHBACK_METRIC_ESTIMATOR_FLOAT_COLS,
];

export const SWITCHBACK_METRIC_FLOAT_COLS_UNCAPPED =
  SWITCHBACK_METRIC_ESTIMATOR_FLOAT_COLS.map((col) => col + "_uncapped");

// Percentile capping columns
export const BASE_METRIC_PERCENTILE_CAPPING_FLOAT_COLS = ["main_cap_value"];

export const RATIO_METRIC_PERCENTILE_CAPPING_FLOAT_COLS = [
  "denominator_cap_value",
];

export const BASE_METRIC_LOWER_PERCENTILE_CAPPING_FLOAT_COLS = [
  "main_cap_value_lower",
];

export const RATIO_METRIC_LOWER_PERCENTILE_CAPPING_FLOAT_COLS = [
  "denominator_cap_value_lower",
];

export const ALL_NON_QUANTILE_METRIC_FLOAT_COLS = [
  ...BASE_METRIC_FLOAT_COLS,
  ...RATIO_METRIC_FLOAT_COLS,
  ...BASE_METRIC_CUPED_FLOAT_COLS,
  ...RATIO_METRIC_CUPED_FLOAT_COLS,
  ...BANDIT_CUPED_FLOAT_COLS,
  ...SWITCHBACK_METRIC_FLOAT_COLS,
  ...BASE_METRIC_PERCENTILE_CAPPING_FLOAT_COLS,
  ...RATIO_METRIC_PERCENTILE_CAPPING_FLOAT_COLS,
  ...BASE_METRIC_LOWER_PERCENTILE_CAPPING_FLOAT_COLS,
  ...RATIO_METRIC_LOWER_PERCENTILE_CAPPING_FLOAT_COLS,
  ...BASE_METRIC_FLOAT_COLS_UNCAPPED,
  ...RATIO_METRIC_FLOAT_COLS_UNCAPPED,
  ...BASE_METRIC_CUPED_FLOAT_COLS_UNCAPPED,
  ...RATIO_METRIC_CUPED_FLOAT_COLS_UNCAPPED,
  ...SWITCHBACK_METRIC_FLOAT_COLS_UNCAPPED,
];
