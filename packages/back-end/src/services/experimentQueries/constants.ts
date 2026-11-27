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

export const SWITCHBACK_METRIC_FLOAT_COLS = [
  // Mean-type: (control_mean, treatment_mean, effect) + 3x3 covariance.
  "sb_value",
  "sb_control_mean",
  "sb_treatment_mean",
  "sb_effect",
  "sb_control_mean_variance",
  "sb_treatment_mean_variance",
  "sb_effect_variance",
  "sb_control_treatment_covariance",
  "sb_control_effect_covariance",
  "sb_treatment_effect_covariance",
  // Ratio: four arm means (num/den x control/treatment) + 4x4 covariance.
  // Abbreviations: n=numerator, d=denominator, c=control, t=treatment.
  "sb_denominator",
  "sb_nc_mean",
  "sb_nt_mean",
  "sb_dc_mean",
  "sb_dt_mean",
  "sb_nc_var",
  "sb_nt_var",
  "sb_dc_var",
  "sb_dt_var",
  "sb_nc_nt_cov",
  "sb_nc_dc_cov",
  "sb_nc_dt_cov",
  "sb_nt_dc_cov",
  "sb_nt_dt_cov",
  "sb_dc_dt_cov",
];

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
];
