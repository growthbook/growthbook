import dataclasses
from functools import partial
from typing import cast
from unittest import TestCase, main as unittest_main
from unittest.mock import patch
import numpy as np
import pandas as pd
import copy

from gbstats.gbstats import (
    AnalysisSettingsForStatsEngine,
    BanditSettingsForStatsEngine,
    MetricSettingsForStatsEngine,
    detect_unknown_variations,
    get_dimension_column_name,
    reduce_dimensionality,
    analyze_metric_df,
    get_metric_dfs,
    variation_statistic_from_metric_row,
    process_analysis,
    process_single_metric,
    process_experiment_results,
    get_bandit_result,
    create_bandit_statistics,
    preprocess_bandits,
)
from gbstats.bayesian.bandits import BanditsSimple, BanditConfig

from gbstats.models.settings import BanditWeightsSinglePeriod
from gbstats.models.statistics import (
    RegressionAdjustedStatistic,
    ProportionStatistic,
    SampleMeanStatistic,
)
from gbstats.models.results import (
    BaselineResponse,
    BayesianVariationResponse,
    BayesianVariationResponseIndividual,
    DimensionResponse,
    FrequentistVariationResponseIndividual,
    MetricStats,
    FrequentistVariationResponse,
)

DECIMALS = 9
round_ = partial(np.round, decimals=DECIMALS)

COUNT_METRIC = MetricSettingsForStatsEngine(
    id="count_metric",
    name="count_metric",
    inverse=False,
    statistic_type="mean",
    main_metric_type="count",
)

QUERY_OUTPUT = [
    {
        "dimension": "one",
        "variation": "one",
        "main_sum": 300,
        "main_sum_squares": 869,
        "users": 120,
        "count": 120,
    },
    {
        "dimension": "one",
        "variation": "zero",
        "main_sum": 270,
        "main_sum_squares": 848.79,
        "users": 100,
        "count": 100,
    },
    {
        "dimension": "two",
        "variation": "one",
        "main_sum": 770,
        "main_sum_squares": 3571,
        "users": 220,
        "count": 220,
    },
    {
        "dimension": "two",
        "variation": "zero",
        "main_sum": 740,
        "main_sum_squares": 3615.59,
        "users": 200,
        "count": 200,
    },
]

MULTI_DIMENSION_STATISTICS_DF = pd.DataFrame(QUERY_OUTPUT)

# used for testing bandits
QUERY_OUTPUT_BANDITS = [
    {
        "dimension": "All",
        "bandit_period": 0,
        "variation": "zero",
        "main_sum": 270,
        "main_sum_squares": 848.79,
        "users": 100,
        "count": 100,
    },
    {
        "dimension": "All",
        "bandit_period": 0,
        "variation": "one",
        "main_sum": 300,
        "main_sum_squares": 869,
        "users": 120,
        "count": 120,
    },
    {
        "dimension": "All",
        "bandit_period": 0,
        "variation": "two",
        "main_sum": 740,
        "main_sum_squares": 1615.59,
        "users": 200,
        "count": 200,
    },
    {
        "dimension": "All",
        "bandit_period": 0,
        "variation": "three",
        "main_sum": 770,
        "main_sum_squares": 1571,
        "users": 220,
        "count": 220,
    },
    {
        "dimension": "All",
        "bandit_period": 1,
        "variation": "zero",
        "main_sum": 270,
        "main_sum_squares": 848.79,
        "users": 100,
        "count": 100,
    },
    {
        "dimension": "All",
        "bandit_period": 1,
        "variation": "one",
        "main_sum": 300,
        "main_sum_squares": 869,
        "users": 120,
        "count": 120,
    },
    {
        "dimension": "All",
        "bandit_period": 1,
        "variation": "two",
        "main_sum": 740,
        "main_sum_squares": 1615.59,
        "users": 200,
        "count": 200,
    },
    {
        "dimension": "All",
        "bandit_period": 1,
        "variation": "three",
        "main_sum": 770,
        "main_sum_squares": 1571,
        "users": 220,
        "count": 220,
    },
]


THIRD_DIMENSION_STATISTICS_DF = pd.DataFrame(
    [
        {
            "dimension": "three",
            "variation": "one",
            "main_sum": 222,
            "main_sum_squares": 555,
            "users": 3000,
            "count": 3000,
        },
        {
            "dimension": "three",
            "variation": "zero",
            "main_sum": 333,
            "main_sum_squares": 999,
            "users": 3001,
            "count": 3001,
        },
    ]
)

RATIO_METRIC = MetricSettingsForStatsEngine(
    id="",
    name="",
    inverse=False,
    statistic_type="ratio",
    main_metric_type="count",
    denominator_metric_type="count",
)

RATIO_RA_METRIC = copy.deepcopy(RATIO_METRIC)
RATIO_RA_METRIC.statistic_type = "ratio_ra"

RATIO_STATISTICS_DF = pd.DataFrame(
    [
        {
            "dimension": "one",
            "variation": "one",
            "users": 120,
            "count": 120,
            "main_sum": 300,
            "main_sum_squares": 869,
            "denominator_sum": 500,
            "denominator_sum_squares": 800,
            "main_denominator_sum_product": -905,
        },
        {
            "dimension": "one",
            "variation": "zero",
            "main_sum": 270,
            "users": 100,
            "count": 100,
            "main_sum_squares": 848.79,
            "denominator_sum": 510,
            "denominator_sum_squares": 810,
            "main_denominator_sum_product": -900,
        },
    ]
)

RATIO_STATISTICS_ADDITIONAL_DIMENSION_DF = RATIO_STATISTICS_DF.copy()
RATIO_STATISTICS_ADDITIONAL_DIMENSION_DF["dimension"] = "fifth"

RATIO_RA_STATISTICS_DF = pd.DataFrame(
    [
        {
            "dimension": "All",
            "variation": "zero",
            "users": 100,
            "count": 100,
            "main_sum": 485.112236689623,
            "main_sum_squares": 2715.484666118136,
            "denominator_sum": 679.9093275844917,
            "denominator_sum_squares": 4939.424001640236,
            "covariate_sum": 192.59138069991536,
            "covariate_sum_squares": 460.076026390857,
            "denominator_pre_sum": 290.1398399750233,
            "denominator_pre_sum_squares": 920.9461385038898,
            "main_covariate_sum_product": 1113.6215759318352,
            "main_denominator_sum_product": 3602.146836776702,
            "main_post_denominator_pre_sum_product": 1559.2878434944676,
            "main_pre_denominator_post_sum_product": 1460.3181079276983,
            "main_pre_denominator_pre_sum_product": 634.239482353647,
            "denominator_post_denominator_pre_sum_product": 2130.9404074446747,
            "theta": None,
        },
        {
            "dimension": "All",
            "variation": "one",
            "users": 100,
            "count": 100,
            "main_sum": 514.7757826608777,
            "main_sum_squares": 2994.897482705013,
            "denominator_sum": 705.4090874383759,
            "denominator_sum_squares": 5291.36604146392,
            "covariate_sum": 206.94157227402536,
            "covariate_sum_squares": 514.2903702246757,
            "denominator_pre_sum": 302.54389139107326,
            "denominator_pre_sum_squares": 994.4506208125663,
            "main_covariate_sum_product": 1237.0953021125997,
            "main_denominator_sum_product": 3918.1561431600717,
            "main_post_denominator_pre_sum_product": 1701.0287270040265,
            "main_pre_denominator_post_sum_product": 1604.075950326651,
            "main_pre_denominator_pre_sum_product": 698.4173425817913,
            "denominator_post_denominator_pre_sum_product": 2292.081739775257,
            "theta": None,
        },
    ]
)


ONE_USER_DF = pd.DataFrame(
    [
        {
            "dimension": "one",
            "variation": "one",
            "main_sum": 1,
            "main_sum_squares": 1,
            "users": 1,
            "count": 1,
        },
        {
            "dimension": "one",
            "variation": "zero",
            "main_sum": 20,
            "main_sum_squares": 443,
            "users": 3,
            "count": 3,
        },
    ]
)

ZERO_DENOM_RATIO_STATISTICS_DF = pd.DataFrame(
    [
        {
            "dimension": "one",
            "variation": "one",
            "users": 120,
            "count": 120,
            "main_sum": 300,
            "main_sum_squares": 869,
            "denominator_sum": 500,
            "denominator_sum_squares": 800,
            "main_denominator_sum_product": -905,
        },
        {
            "dimension": "one",
            "variation": "zero",
            "main_sum": 270,
            "users": 100,
            "count": 100,
            "main_sum_squares": 848.79,
            "denominator_sum": 0,
            "denominator_sum_squares": 0,
            "main_denominator_sum_product": 0,
        },
    ]
)

RA_METRIC = MetricSettingsForStatsEngine(
    id="",
    name="",
    inverse=False,
    statistic_type="mean_ra",
    main_metric_type="count",
    covariate_metric_type="count",
)

RA_STATISTICS_DF = pd.DataFrame(
    [
        {
            "dimension": "All",
            "variation": "one",
            "main_sum": 222,
            "main_sum_squares": 555,
            "covariate_sum": 120,
            "covariate_sum_squares": 405,
            "main_covariate_sum_product": -10,
            "users": 3000,
            "count": 3000,
        },
        {
            "dimension": "All",
            "variation": "zero",
            "main_sum": 300,
            "main_sum_squares": 600,
            "covariate_sum": 210,
            "covariate_sum_squares": 415,
            "main_covariate_sum_product": -20,
            "users": 3001,
            "count": 3001,
        },
    ]
)

DEFAULT_ANALYSIS = AnalysisSettingsForStatsEngine(
    var_names=["zero", "one"],
    var_ids=["0", "1"],
    weights=[0.5, 0.5],
    baseline_index=0,
    dimension="All",
    stats_engine="bayesian",
    sequential_testing_enabled=False,
    sequential_tuning_parameter=5000,
    difference_type="relative",
    phase_length_days=1,
    alpha=0.05,
    max_dimensions=20,
    one_sided_intervals=False,
    use_covariate_as_response=False,
)


BANDIT_ANALYSIS = BanditSettingsForStatsEngine(
    var_names=["zero", "one", "two", "three"],
    var_ids=["zero", "one", "two", "three"],
    current_weights=[1 / 4] * 4,
    reweight=True,
    decision_metric="count_metric",
    bandit_weights_seed=int(100),
    weight_by_period=True,
    top_two=True,
)


class TestProcessSingleMetricAnalysisIsolation(TestCase):
    def test_one_analysis_failure_does_not_discard_the_others(self):
        good_analysis = dataclasses.replace(DEFAULT_ANALYSIS, dimension="All")
        bad_analysis = dataclasses.replace(DEFAULT_ANALYSIS, dimension="country")
        good_dimensions = [DimensionResponse(dimension="All", srm=1.0, variations=[])]

        def process(**kwargs):
            if kwargs["analysis"].dimension == "country":
                raise ValueError("boom")
            return good_dimensions

        with patch("gbstats.gbstats.process_analysis", side_effect=process):
            result = process_single_metric(
                rows=QUERY_OUTPUT,
                metric=COUNT_METRIC,
                analyses=[good_analysis, bad_analysis],
            )

        # One aligned slot per requested analysis
        self.assertEqual(len(result.analyses), 2)

        self.assertIsNone(result.analyses[0].error)
        self.assertEqual(result.analyses[0].dimensions, good_dimensions)

        self.assertEqual(result.analyses[1].dimensions, [])
        self.assertEqual(result.analyses[1].error, "boom")
        analysis_traceback = result.analyses[1].traceback
        assert analysis_traceback is not None
        self.assertIn("ValueError: boom", analysis_traceback)

    def test_quantile_skip_keeps_analyses_aligned(self):
        quantile_metric = dataclasses.replace(
            COUNT_METRIC, statistic_type="quantile_unit"
        )
        skipped_analysis = dataclasses.replace(DEFAULT_ANALYSIS, dimension="")
        kept_analysis = dataclasses.replace(DEFAULT_ANALYSIS, dimension="country")
        kept_dimensions = [
            DimensionResponse(dimension="country", srm=1.0, variations=[])
        ]

        rows = [{**r, "dim_exp": r["dimension"]} for r in QUERY_OUTPUT]

        with patch("gbstats.gbstats.process_analysis", return_value=kept_dimensions):
            result = process_single_metric(
                rows=rows,
                metric=quantile_metric,
                analyses=[skipped_analysis, kept_analysis],
            )

        self.assertEqual(len(result.analyses), 2)
        self.assertEqual(result.analyses[0].dimensions, [])
        self.assertIsNone(result.analyses[0].error)
        self.assertEqual(result.analyses[1].dimensions, kept_dimensions)


class TestClusterExperimentDimensionIsolation(TestCase):
    """Cluster experiments must keep each cluster whole.

    Worked example: one variation, 2 clusters A and B with metric totals 20 and
    40, each split evenly across a sub-unit dimension "slice" (X/Y):

        cluster  slice X  slice Y  cluster total
        A        10       10       20
        B        20       20       40

    Correct overall (whole clusters {20, 40}):            n=2, mean=30, var=200.
    Each slice (per-cluster portions within slice {10,20}): n=2, mean=15, var=50.
    Reaggregating the (slice, cluster) rows to an overall splits each cluster
    across slices and double-counts it:                   n=4, mean=15, var=100/3.
    """

    # Dimensionless parent query: SQL has already rolled the sub-units up to one
    # row per variation over whole clusters (n=2 clusters, sum 20+40=60,
    # squares 20^2 + 40^2 = 2000).
    PARENT_ROWS = [
        {
            "variation": "zero",
            "main_sum": 60,
            "main_sum_squares": 2000,
            "users": 2,
            "count": 2,
        }
    ]

    # Isolated per-dimension query: one row per (variation, slice), each rolled
    # up over whole clusters within the slice (portions {10, 20} -> sum 30,
    # squares 10^2 + 20^2 = 500 per slice).
    ISOLATED_SLICE_ROWS = [
        {
            "variation": "zero",
            "dim_exp_slice": "X",
            "main_sum": 30,
            "main_sum_squares": 500,
            "users": 2,
            "count": 2,
        },
        {
            "variation": "zero",
            "dim_exp_slice": "Y",
            "main_sum": 30,
            "main_sum_squares": 500,
            "users": 2,
            "count": 2,
        },
    ]

    def _baseline_stat(self, df_entry):
        stat = variation_statistic_from_metric_row(
            df_entry.data.iloc[0], "baseline", COUNT_METRIC
        )
        assert isinstance(stat, SampleMeanStatistic)
        return stat

    def test_dimensionless_parent_keeps_clusters_whole(self):
        df = get_metric_dfs(pd.DataFrame(self.PARENT_ROWS), {"zero": 0}, ["zero"])
        self.assertEqual(len(df), 1)
        stat = self._baseline_stat(df[0])
        self.assertEqual(stat.n, 2)
        self.assertEqual(stat.mean, 30)
        self.assertEqual(stat.variance, 200)

    def test_isolated_slice_is_cluster_robust(self):
        df = get_metric_dfs(
            pd.DataFrame(self.ISOLATED_SLICE_ROWS),
            {"zero": 0},
            ["zero"],
            dimension="exp:slice",
        )
        by_dim = {d.dimension: d for d in df}
        self.assertEqual(set(by_dim), {"X", "Y"})
        for slice_value in ("X", "Y"):
            stat = self._baseline_stat(by_dim[slice_value])
            self.assertEqual(stat.n, 2)
            self.assertEqual(stat.mean, 15)
            self.assertEqual(stat.variance, 50)

    def test_reaggregating_slice_rows_breaks_the_overall(self):
        # Regression witness: the OLD behavior computed the overall by collapsing
        # the (slice, cluster) rows, which splits each cluster across slices
        # (summing 500 + 500 instead of 2000 and double-counting clusters). This
        # is exactly what the fix (dimensionless parent + isolated breakdowns)
        # and the gbstats guard prevent.
        df = get_metric_dfs(
            pd.DataFrame(self.ISOLATED_SLICE_ROWS), {"zero": 0}, ["zero"]
        )
        self.assertEqual(len(df), 1)
        wrong = self._baseline_stat(df[0])
        self.assertEqual(wrong.n, 4)  # 2 clusters double-counted
        self.assertEqual(wrong.mean, 15)  # wrong: whole-cluster overall is 30
        self.assertAlmostEqual(wrong.variance, 100 / 3)  # wrong: should be 200

        correct = self._baseline_stat(
            get_metric_dfs(pd.DataFrame(self.PARENT_ROWS), {"zero": 0}, ["zero"])[0]
        )
        self.assertNotEqual(wrong.mean, correct.mean)
        self.assertNotEqual(wrong.variance, correct.variance)

    def test_cluster_overall_guard_rejects_dimension_bearing_rows(self):
        analysis = dataclasses.replace(
            DEFAULT_ANALYSIS, dimension="", is_cluster_experiment=True
        )
        with patch("gbstats.gbstats.process_analysis") as mock_process:
            result = process_single_metric(
                rows=self.ISOLATED_SLICE_ROWS,
                metric=COUNT_METRIC,
                analyses=[analysis],
            )
        # Guard fired before reaggregating, so process_analysis never ran.
        mock_process.assert_not_called()
        self.assertEqual(len(result.analyses), 1)
        error = result.analyses[0].error
        assert error is not None
        self.assertIn("dimensionless", error)

    def test_cluster_overall_allows_dimensionless_rows(self):
        analysis = dataclasses.replace(
            DEFAULT_ANALYSIS, dimension="", is_cluster_experiment=True
        )
        sentinel = [DimensionResponse(dimension="", srm=1.0, variations=[])]
        with patch(
            "gbstats.gbstats.process_analysis", return_value=sentinel
        ) as mock_process:
            result = process_single_metric(
                rows=self.PARENT_ROWS, metric=COUNT_METRIC, analyses=[analysis]
            )
        mock_process.assert_called_once()
        self.assertIsNone(result.analyses[0].error)
        self.assertEqual(result.analyses[0].dimensions, sentinel)

    def test_non_cluster_overall_allows_dimension_bearing_rows(self):
        # Non-cluster overall analyses legitimately reaggregate a dimension-bearing
        # frame (each unit lands in exactly one slice), so the guard must not fire.
        analysis = dataclasses.replace(
            DEFAULT_ANALYSIS, dimension="", is_cluster_experiment=False
        )
        sentinel = [DimensionResponse(dimension="", srm=1.0, variations=[])]
        with patch(
            "gbstats.gbstats.process_analysis", return_value=sentinel
        ) as mock_process:
            result = process_single_metric(
                rows=self.ISOLATED_SLICE_ROWS,
                metric=COUNT_METRIC,
                analyses=[analysis],
            )
        mock_process.assert_called_once()
        self.assertIsNone(result.analyses[0].error)


class TestCreateBanditStatisticsBinomial(TestCase):
    """Binomial bandit rows carry the period-weighted variance in main_sum_squares."""

    # One folded row per variation, as the bandit SQL produces it. The
    # main_sum_squares values are not sum (what iid binomial data would give)
    # because the period weighting inflates the variance of the mean.
    ROWS = pd.DataFrame(
        [
            {
                "dimension": "All",
                "variation": "zero",
                "main_sum": 30.0,
                "main_sum_squares": 45.0,
                "users": 300,
                "count": 300,
            },
            {
                "dimension": "All",
                "variation": "one",
                "main_sum": 36.0,
                "main_sum_squares": 60.0,
                "users": 300,
                "count": 300,
            },
        ]
    )
    # Binomial is coerced to count upstream, so the metric that actually reaches
    # create_bandit_statistics is a count metric.
    METRIC = COUNT_METRIC

    def _stats(self, rows):
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        return create_bandit_statistics(df[0].data.iloc[0], self.METRIC, 2)

    def test_uses_period_weighted_variance_from_row(self):
        stats = self._stats(self.ROWS)
        for stat, row in zip(stats, self.ROWS.itertuples()):
            assert isinstance(stat, SampleMeanStatistic)
            self.assertEqual(stat.n, row.users)
            self.assertEqual(stat.sum, row.main_sum)
            self.assertEqual(stat.sum_squares, row.main_sum_squares)
            iid_variance = ProportionStatistic(n=stat.n, sum=stat.sum).variance
            self.assertGreater(stat.variance, iid_variance)

    def test_keeps_folded_sum_squares_below_the_sum(self):
        # Two equally weighted periods at 10% and 90% conversion: the period
        # weighting removes the between-period spread, so the folded
        # main_sum_squares (102.09) is below the sum (150) and must be kept.
        rows = self.ROWS.copy()
        rows.loc[0, ["main_sum", "main_sum_squares"]] = [150.0, 102.09]
        stat = self._stats(rows)[0]
        assert isinstance(stat, SampleMeanStatistic)
        self.assertEqual(stat.sum_squares, 102.09)
        self.assertLess(
            stat.variance,
            SampleMeanStatistic(n=300, sum=150.0, sum_squares=150.0).variance,
        )

    def test_rejects_binomial_metric(self):
        # A binomial metric should have been coerced to count upstream.
        binomial_metric = dataclasses.replace(COUNT_METRIC, main_metric_type="binomial")
        df = get_metric_dfs(self.ROWS, {"zero": 0, "one": 1}, ["zero", "one"])
        with self.assertRaises(ValueError):
            create_bandit_statistics(df[0].data.iloc[0], binomial_metric, 2)


class TestBanditMinVariationWeightFloor(TestCase):
    def _bandit(self, min_variation_weight):
        # one dominant arm, so several raw Thompson weights fall below the floor
        stats = [
            SampleMeanStatistic(n=1000, sum=10, sum_squares=2000),
            SampleMeanStatistic(n=1000, sum=20, sum_squares=2000),
            SampleMeanStatistic(n=1000, sum=30, sum_squares=2000),
            SampleMeanStatistic(n=1000, sum=300, sum_squares=20000),
        ]
        config = BanditConfig(
            bandit_weights_seed=100,
            top_two=True,
            inverse=False,
            min_variation_weight=min_variation_weight,
        )
        return BanditsSimple(stats, [1 / 4] * 4, config)

    def test_floor_is_additive_on_the_simplex(self):
        n, f = 4, 0.1
        # same fixed seed -> identical Thompson draws, so the f=0 result is w
        w = np.array(self._bandit(0.0).compute_result().bandit_weights)
        p = np.array(self._bandit(f).compute_result().bandit_weights)
        # every arm gets at least the floor, and the weights still sum to 1
        self.assertTrue(np.all(p >= f - 1e-9))
        self.assertAlmostEqual(float(np.sum(p)), 1.0, places=9)
        # additive-simplex identity: p_i = f + (1 - n * f) * w_i
        np.testing.assert_allclose(p, f + (1.0 - n * f) * w, atol=1e-9)

    def test_zero_floor_is_pure_thompson(self):
        w = np.array(self._bandit(0.0).compute_result().bandit_weights)
        self.assertAlmostEqual(float(np.sum(w)), 1.0, places=9)
        self.assertTrue(np.all(w >= -1e-12))

    def test_floor_too_large_falls_back_to_uniform(self):
        # n * f = 4 * 0.5 > 1 cannot fit on the simplex -> uniform allocation
        p = np.array(self._bandit(0.5).compute_result().bandit_weights)
        np.testing.assert_allclose(p, np.full(4, 1 / 4), atol=1e-9)

    def test_negative_floor_is_clamped_to_zero(self):
        # a negative floor must not produce weights outside [0, 1]; clamps to f=0
        w = np.array(self._bandit(0.0).compute_result().bandit_weights)
        p = np.array(self._bandit(-0.3).compute_result().bandit_weights)
        self.assertTrue(np.all(p >= -1e-12) and np.all(p <= 1 + 1e-9))
        self.assertAlmostEqual(float(np.sum(p)), 1.0, places=9)
        np.testing.assert_allclose(p, w, atol=1e-9)


class TestGetMetricDf(TestCase):
    def test_get_metric_dfs_missing_count(self):
        rows = MULTI_DIMENSION_STATISTICS_DF.drop("count", axis=1)
        dimension_metric_data = get_metric_dfs(
            rows,
            {"zero": 0, "one": 1},
            ["zero", "one"],
        )
        for d in dimension_metric_data:
            for row in d.data.iterrows():
                self.assertEqual(row[1]["baseline_count"], row[1]["baseline_users"])
                self.assertEqual(row[1]["v1_count"], row[1]["v1_users"])


class TestVariationStatisticBuilder(TestCase):
    def test_ra_statistic_type(self):
        test_row = pd.Series(
            {
                "statistic_type": "mean_ra",
                "baseline_main_sum": 222,
                "baseline_main_sum_squares": 555,
                "baseline_covariate_sum": 120,
                "baseline_covariate_sum_squares": 405,
                "baseline_main_covariate_sum_product": -10,
                "baseline_users": 3000,
                "baseline_count": 3000,
                "v1_main_sum": 333,
                "v1_main_sum_squares": 999,
                "v1_covariate_sum": 210,
                "v1_covariate_sum_squares": 415,
                "v1_main_covariate_sum_product": -20,
                "v1_users": 3001,
                "v1_count": 3001,
            }
        )
        baseline_stat = variation_statistic_from_metric_row(
            test_row, prefix="baseline", metric=RA_METRIC
        )
        v1_stat = variation_statistic_from_metric_row(
            test_row, prefix="v1", metric=RA_METRIC
        )
        self.assertIsInstance(baseline_stat, RegressionAdjustedStatistic)
        self.assertIsInstance(v1_stat, RegressionAdjustedStatistic)

        expected_baseline_post_stat = SampleMeanStatistic(
            n=3000, sum=222, sum_squares=555
        )
        expected_baseline_pre_stat = SampleMeanStatistic(
            n=3000, sum=120, sum_squares=405
        )
        expected_baseline_pre_post_sum_product = -10
        expected_baseline_n = 3000
        self.assertEqual(
            baseline_stat,
            RegressionAdjustedStatistic(
                post_statistic=expected_baseline_post_stat,
                pre_statistic=expected_baseline_pre_stat,
                post_pre_sum_of_products=expected_baseline_pre_post_sum_product,
                n=expected_baseline_n,
                theta=None,
            ),
        )


class TestGetDimensionColumnName(TestCase):
    def test_get_dimension_column_name(self):
        self.assertEqual(get_dimension_column_name("pre:date"), "dim_pre_date")
        self.assertEqual(get_dimension_column_name("pre:activation"), "dim_activation")
        self.assertEqual(get_dimension_column_name("exp:country"), "dim_exp_country")
        self.assertEqual(
            get_dimension_column_name("precomputed:country"), "dim_exp_country"
        )
        self.assertEqual(get_dimension_column_name("dim_abc"), "dim_unit_dim_abc")
        self.assertEqual(get_dimension_column_name(""), "dimension")

    def test_custom_dimension_column_names(self):
        # Neither may map into the dim_exp_ namespace (post-stratification
        # treats those as strata columns)
        self.assertEqual(
            get_dimension_column_name("cutoff:2026-01-15T00:12:00.000Z"),
            "dim_cutoff",
        )
        self.assertEqual(
            get_dimension_column_name("combo:exp:country::dim_abc"),
            "dim_combo",
        )


class TestDetectVariations(TestCase):
    def test_unknown_variations(self):
        rows = MULTI_DIMENSION_STATISTICS_DF
        self.assertEqual(detect_unknown_variations(rows, {"zero", "one"}), set())
        self.assertEqual(detect_unknown_variations(rows, {"zero", "hello"}), {"one"})
        self.assertEqual(
            detect_unknown_variations(rows, {"hello", "world"}), {"one", "zero"}
        )

    def test_multiple_exposures(self):
        rows = pd.concat(
            [
                MULTI_DIMENSION_STATISTICS_DF,
                pd.DataFrame(
                    [
                        {
                            "dimension": "All",
                            "variation": "__multiple__",
                            "main_sum": 99,
                            "main_sum_squares": 9999,
                            "users": 500,
                        }
                    ]
                ),
            ]
        )
        self.assertEqual(detect_unknown_variations(rows, {"zero", "one"}), set())
        self.assertEqual(
            detect_unknown_variations(rows, {"zero", "one"}, {"some_other"}),
            {"__multiple__"},
        )


class TestReduceDimensionality(TestCase):
    def test_reduce_dimensionality(self):
        rows = pd.concat([MULTI_DIMENSION_STATISTICS_DF, THIRD_DIMENSION_STATISTICS_DF])
        df = get_metric_dfs(
            rows,
            {"zero": 0, "one": 1},
            ["zero", "one"],
        )
        reduced_3 = reduce_dimensionality(df, num_variations=2, max=3)
        reduced_2 = reduce_dimensionality(df, num_variations=2, max=2)

        self.assertEqual(len(reduced_3), 3)
        self.assertEqual(reduced_3[0].data.at[0, "dimension"], "three")
        self.assertEqual(reduced_3[0].data.at[0, "v1_main_sum"], 222)
        self.assertEqual(len(reduced_2), 2)
        self.assertEqual(reduced_2[1].data.at[0, "dimension"], "(other)")
        self.assertEqual(reduced_2[1].data.at[0, "v1_main_sum"], 1070)
        self.assertEqual(reduced_2[1].data.at[0, "v1_main_sum_squares"], 4440)
        self.assertEqual(reduced_2[1].data.at[0, "v1_users"], 340)
        self.assertEqual(reduced_2[1].data.at[0, "baseline_users"], 300)
        self.assertEqual(reduced_2[1].data.at[0, "baseline_main_sum"], 1010)
        self.assertEqual(reduced_2[1].data.at[0, "baseline_main_sum_squares"], 4464.38)

    def test_reduce_dimensionality_ratio(self):
        rows = pd.concat(
            [RATIO_STATISTICS_DF, RATIO_STATISTICS_ADDITIONAL_DIMENSION_DF]
        )
        df = get_metric_dfs(
            rows,
            {"zero": 0, "one": 1},
            ["zero", "one"],
        )

        reduced_20 = reduce_dimensionality(df, num_variations=2, max=20)
        self.assertEqual(len(reduced_20), 2)
        self.assertEqual(reduced_20[0].data.at[0, "dimension"], "one")
        self.assertEqual(reduced_20[0].data.at[0, "v1_users"], 120)
        self.assertEqual(reduced_20[0].data.at[0, "v1_main_sum"], 300)
        self.assertEqual(reduced_20[0].data.at[0, "v1_main_sum_squares"], 869)
        self.assertEqual(reduced_20[0].data.at[0, "v1_denominator_sum"], 500)
        self.assertEqual(reduced_20[0].data.at[0, "v1_denominator_sum_squares"], 800)
        self.assertEqual(
            reduced_20[0].data.at[0, "v1_main_denominator_sum_product"], -905
        )
        self.assertEqual(reduced_20[0].data.at[0, "baseline_users"], 100)
        self.assertEqual(reduced_20[0].data.at[0, "baseline_main_sum"], 270)
        self.assertEqual(reduced_20[0].data.at[0, "baseline_main_sum_squares"], 848.79)
        self.assertEqual(reduced_20[0].data.at[0, "baseline_denominator_sum"], 510)
        self.assertEqual(
            reduced_20[0].data.at[0, "baseline_denominator_sum_squares"], 810
        )
        self.assertEqual(
            reduced_20[0].data.at[0, "baseline_main_denominator_sum_product"], -900
        )

        reduced_1 = reduce_dimensionality(df, num_variations=2, max=1)
        self.assertEqual(len(reduced_1), 1)
        self.assertEqual(reduced_1[0].data.at[0, "dimension"], "(other)")
        self.assertEqual(reduced_1[0].data.at[0, "v1_users"], 120 * 2)
        self.assertEqual(reduced_1[0].data.at[0, "v1_main_sum"], 300 * 2)
        self.assertEqual(reduced_1[0].data.at[0, "v1_main_sum_squares"], 869 * 2)
        self.assertEqual(reduced_1[0].data.at[0, "v1_denominator_sum"], 500 * 2)
        self.assertEqual(reduced_1[0].data.at[0, "v1_denominator_sum_squares"], 800 * 2)
        self.assertEqual(
            reduced_1[0].data.at[0, "v1_main_denominator_sum_product"], -905 * 2
        )
        self.assertEqual(reduced_1[0].data.at[0, "baseline_users"], 100 * 2)
        self.assertEqual(reduced_1[0].data.at[0, "baseline_main_sum"], 270 * 2)
        self.assertEqual(
            reduced_1[0].data.at[0, "baseline_main_sum_squares"], 848.79 * 2
        )
        self.assertEqual(reduced_1[0].data.at[0, "baseline_denominator_sum"], 510 * 2)
        self.assertEqual(
            reduced_1[0].data.at[0, "baseline_denominator_sum_squares"], 810 * 2
        )
        self.assertEqual(
            reduced_1[0].data.at[0, "baseline_main_denominator_sum_product"], -900 * 2
        )


class TestAnalyzeMetricDfBayesian(TestCase):
    # New usage (no mean/stddev correction)
    def test_get_metric_dfs_new(self):
        rows = MULTI_DIMENSION_STATISTICS_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df, num_variations=2, metric=COUNT_METRIC, analysis=DEFAULT_ANALYSIS
        )
        self.assertEqual(len(result), 2)

        self.assertEqual(result[0].dimension, "one")
        self.assertEqual(round_(result[0].variations[0].cr), 2.7)
        self.assertEqual(round_(result[0].variations[1].cr), 2.5)
        if isinstance(result[0].variations[1], BayesianVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].risk[1]), 0.075691131)
            self.assertEqual(round_(result[0].variations[1].expected), -0.074074074)
            self.assertEqual(round_(result[0].variations[1].chanceToWin), 0.071834168)
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )

    def test_get_metric_dfs_bayesian_ratio(self):
        rows = RATIO_STATISTICS_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df, num_variations=2, metric=RATIO_METRIC, analysis=DEFAULT_ANALYSIS
        )

        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].dimension, "one")
        self.assertEqual(round_(result[0].variations[0].cr), 0.529411765)
        self.assertEqual(round_(result[0].variations[1].cr), 0.6)
        if isinstance(result[0].variations[1], BayesianVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].risk[1]), 0.050934045)
            self.assertEqual(round_(result[0].variations[1].expected), 0.133333333)
            self.assertEqual(round_(result[0].variations[1].chanceToWin), 0.694926359)
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )

    def test_get_metric_dfs_inverse(self):
        rows = MULTI_DIMENSION_STATISTICS_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=dataclasses.replace(COUNT_METRIC, inverse=True),
            analysis=DEFAULT_ANALYSIS,
        )

        self.assertEqual(len(result), 2)
        self.assertEqual(result[0].dimension, "one")
        self.assertEqual(round_(result[0].variations[0].cr), 2.7)
        self.assertEqual(round_(result[0].variations[1].cr), 2.5)
        if isinstance(result[0].variations[1], BayesianVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].risk[1]), 0.001617057)
            self.assertEqual(round_(result[0].variations[1].expected), -0.074074074)
            self.assertEqual(
                round_(result[0].variations[1].chanceToWin), 1 - 0.071834168
            )
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )

    def test_get_metric_dfs_zero_val(self):
        rows = ONE_USER_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=dataclasses.replace(COUNT_METRIC, inverse=True),
            analysis=DEFAULT_ANALYSIS,
        )

        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].dimension, "one")
        self.assertEqual(round_(result[0].variations[0].cr), 6.666666667)
        self.assertEqual(round_(result[0].variations[1].cr), 1)
        if isinstance(result[0].variations[1], BayesianVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].risk[1]), 0)
            self.assertEqual(round_(result[0].variations[1].expected), 0)
            self.assertEqual(round_(result[0].variations[1].chanceToWin), 0.5)
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )

    def test_get_metric_dfs_ratio_zero_denom(self):
        rows = ZERO_DENOM_RATIO_STATISTICS_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df, num_variations=2, metric=RATIO_METRIC, analysis=DEFAULT_ANALYSIS
        )
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].dimension, "one")
        self.assertEqual(round_(result[0].variations[0].cr), 0)
        self.assertEqual(round_(result[0].variations[1].cr), 0.6)
        if isinstance(result[0].variations[1], BayesianVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].risk[1]), 0)
            self.assertEqual(round_(result[0].variations[1].expected), 0)
            self.assertEqual(round_(result[0].variations[1].chanceToWin), 0.5)
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )


class TestAnalyzeMetricDfFrequentist(TestCase):
    def test_get_metric_dfs_frequentist(self):
        rows = MULTI_DIMENSION_STATISTICS_DF
        df = get_metric_dfs(
            rows,
            {"zero": 0, "one": 1},
            ["zero", "one"],
        )
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=COUNT_METRIC,
            analysis=dataclasses.replace(DEFAULT_ANALYSIS, stats_engine="frequentist"),
        )

        self.assertEqual(len(result), 2)
        self.assertEqual(result[0].dimension, "one")
        self.assertEqual(round_(result[0].variations[0].cr), 2.7)
        self.assertEqual(round_(result[0].variations[1].cr), 2.5)
        if isinstance(result[0].variations[1], FrequentistVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].expected), -0.074074074)
            if result[0].variations[1].pValue is not None:
                self.assertEqual(round_(result[0].variations[1].pValue), 0.145219005)
            else:
                raise ValueError(
                    f"pValue is None for variation response: {result[0].variations[1]}"
                )
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )

    def test_effect_moments_on_each_dimension(self):
        df = get_metric_dfs(
            MULTI_DIMENSION_STATISTICS_DF,
            {"zero": 0, "one": 1},
            ["zero", "one"],
        )
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=COUNT_METRIC,
            analysis=dataclasses.replace(DEFAULT_ANALYSIS, stats_engine="frequentist"),
        )

        self.assertEqual(len(result), 2)
        for dimension in result:
            baseline, variation = dimension.variations
            self.assertFalse(hasattr(baseline, "effectMoments"))
            assert isinstance(variation, FrequentistVariationResponseIndividual)
            assert variation.effectMoments is not None
            self.assertEqual(
                variation.effectMoments.pointEstimate, variation.uplift.mean
            )
            self.assertEqual(
                variation.effectMoments.standardError, variation.uplift.stddev
            )

    def test_get_metric_dfs_frequentist_ratio(self):
        rows = RATIO_STATISTICS_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=RATIO_METRIC,
            analysis=dataclasses.replace(DEFAULT_ANALYSIS, stats_engine="frequentist"),
        )

        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].dimension, "one")
        self.assertEqual(round_(result[0].variations[0].cr), 0.529411765)
        self.assertEqual(round_(result[0].variations[1].cr), 0.6)
        if isinstance(result[0].variations[1], FrequentistVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].expected), 0.133333333)
            if result[0].variations[1].pValue is not None:
                self.assertEqual(round_(result[0].variations[1].pValue), 0.610663339)
            else:
                raise ValueError(
                    f"pValue is None for variation response: {result[0].variations[1]}"
                )
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )

    def test_get_metric_dfs_zero_val(self):
        rows = ONE_USER_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=COUNT_METRIC,
            analysis=dataclasses.replace(DEFAULT_ANALYSIS, stats_engine="frequentist"),
        )

        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].dimension, "one")
        self.assertEqual(round_(result[0].variations[0].cr), 6.666666667)
        self.assertEqual(round_(result[0].variations[1].cr), 1)
        if isinstance(result[0].variations[1], FrequentistVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].expected), 0)
            if result[0].variations[1].pValue is not None:
                self.assertEqual(round_(result[0].variations[1].pValue), 1)
            else:
                raise ValueError(
                    f"pValue is None for variation response: {result[0].variations[1]}"
                )
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )

    def test_get_metric_dfs_ratio_zero_denom(self):
        rows = ZERO_DENOM_RATIO_STATISTICS_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=RATIO_METRIC,
            analysis=dataclasses.replace(DEFAULT_ANALYSIS, stats_engine="frequentist"),
        )

        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].dimension, "one")
        self.assertEqual(round_(result[0].variations[0].cr), 0)
        self.assertEqual(round_(result[0].variations[1].cr), 0.6)
        if isinstance(result[0].variations[1], FrequentistVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].expected), 0)
            if result[0].variations[1].pValue is not None:
                self.assertEqual(round_(result[0].variations[1].pValue), 1)
            else:
                raise ValueError(
                    f"pValue is None for variation response: {result[0].variations[1]}"
                )
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )
        self.assertEqual(round_(result[0].variations[1].pValue), 1)


class TestAnalyzeMetricDfRegressionAdjustment(TestCase):
    def test_analyze_metric_df_ra(self):
        rows = RA_STATISTICS_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=RA_METRIC,
            analysis=dataclasses.replace(DEFAULT_ANALYSIS, stats_engine="frequentist"),
        )

        # Test that metric mean is unadjusted
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].dimension, "All")
        self.assertEqual(round_(result[0].variations[0].cr), 0.099966678)
        self.assertEqual(round_(result[0].variations[0].stats.mean), 0.099966678)
        self.assertEqual(round_(result[0].variations[1].cr), 0.074)
        self.assertEqual(round_(result[0].variations[1].stats.mean), 0.074)
        if isinstance(result[0].variations[1], FrequentistVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].expected), -0.281707154)
            if result[0].variations[1].pValue is not None:
                self.assertEqual(round_(result[0].variations[1].pValue), 0.003732549)
            else:
                raise ValueError(
                    f"pValue is None for variation response: {result[0].variations[1]}"
                )
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )
        # But difference is not just DIM / control mean, like it used to be
        self.assertNotEqual(
            np.round(result[0].variations[1].expected, 3),
            (0.074 - 0.110963012) / 0.110963012,
        )

    def test_analyze_metric_df_ra_proportion(self):
        rows = RA_STATISTICS_DF.copy()
        # override default DF
        rows.drop(columns=["main_sum_squares", "covariate_sum_squares"], inplace=True)
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=dataclasses.replace(
                RA_METRIC,
                main_metric_type="binomial",
                covariate_metric_type="binomial",
            ),
            analysis=dataclasses.replace(DEFAULT_ANALYSIS, stats_engine="frequentist"),
        )

        # Test that metric mean is unadjusted
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].dimension, "All")
        self.assertEqual(round_(result[0].variations[0].cr), 0.099966678)
        self.assertEqual(round_(result[0].variations[0].stats.mean), 0.099966678)
        self.assertEqual(round_(result[0].variations[1].cr), 0.074)
        self.assertEqual(round_(result[0].variations[1].stats.mean), 0.074)
        if isinstance(result[0].variations[1], FrequentistVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].expected), -0.31620216)
            if result[0].variations[1].pValue is not None:
                self.assertEqual(round_(result[0].variations[1].pValue), 0.000000353)
            else:
                raise ValueError(
                    f"pValue is None for variation response: {result[0].variations[1]}"
                )
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )
        self.assertEqual(round_(result[0].variations[1].pValue), 0.000000353)

    def test_analyze_metric_df_ratio_ra(self):
        rows = RATIO_RA_STATISTICS_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=RATIO_RA_METRIC,
            analysis=dataclasses.replace(DEFAULT_ANALYSIS, stats_engine="frequentist"),
        )
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].dimension, "All")
        self.assertEqual(round_(result[0].variations[0].cr), 0.713495487)
        self.assertEqual(round_(result[0].variations[0].stats.mean), 0.713495487)
        self.assertEqual(round_(result[0].variations[1].cr), 0.729754963)
        self.assertEqual(round_(result[0].variations[1].stats.mean), 0.729754963)
        if isinstance(result[0].variations[1], FrequentistVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].expected), -0.000701483)
            if result[0].variations[1].pValue is not None:
                self.assertEqual(round_(result[0].variations[1].pValue), 0.857710405)
            else:
                raise ValueError(
                    f"pValue is None for variation response: {result[0].variations[1]}"
                )
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )


class TestUseCovariateAsResponse(TestCase):
    def test_no_covariates(self):
        rows = QUERY_OUTPUT
        df = get_metric_dfs(
            pd.DataFrame(rows),
            {"zero": 0, "one": 1},
            ["zero", "one"],
            dimension="All",
            post_stratify=False,
        )
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=COUNT_METRIC,
            analysis=dataclasses.replace(
                DEFAULT_ANALYSIS,
                stats_engine="frequentist",
                difference_type="absolute",
                use_covariate_as_response=True,
            ),
        )

        df_no_data = pd.DataFrame(copy.deepcopy(QUERY_OUTPUT))
        df_no_data["main_sum"] = 0.0
        df_no_data["main_sum_squares"] = 0.0
        df_pre = get_metric_dfs(df_no_data, {"zero": 0, "one": 1}, ["zero", "one"])
        result_true = analyze_metric_df(
            df_pre,
            num_variations=2,
            metric=COUNT_METRIC,
            analysis=dataclasses.replace(
                DEFAULT_ANALYSIS, stats_engine="frequentist", difference_type="absolute"
            ),
        )
        # when we run use_covariate_as_response=True, we expect the variation means to still be returned
        # this is not done when calculating result_true
        result_true[0].variations[0].value = result[0].variations[0].value
        result_true[0].variations[1].value = result[0].variations[1].value
        result_true[1].variations[0].value = result[1].variations[0].value
        result_true[1].variations[1].value = result[1].variations[1].value
        self.assertEqual(
            result,
            result_true,
        )

    def test_use_covariate_as_response_ra_proportion(self):
        rows = RA_STATISTICS_DF
        df = get_metric_dfs(
            rows=rows,
            var_id_map={"zero": 0, "one": 1},
            var_names=["zero", "one"],
            dimension=DEFAULT_ANALYSIS.dimension,
            post_stratify=DEFAULT_ANALYSIS.post_stratification_enabled,
        )
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=dataclasses.replace(
                RA_METRIC, main_metric_type="binomial", covariate_metric_type="binomial"
            ),
            analysis=dataclasses.replace(
                DEFAULT_ANALYSIS,
                stats_engine="frequentist",
                difference_type="absolute",
                use_covariate_as_response=True,
            ),
        )
        drop_cols = [
            "main_sum",
            "main_sum_squares",
            "main_covariate_sum_product",
            "covariate_sum_squares",
        ]
        mapping = {
            "covariate_sum": "main_sum",
        }
        rows_pre = (
            copy.deepcopy(RA_STATISTICS_DF)
            .drop(columns=drop_cols)
            .rename(columns=mapping)
        )
        df_pre = get_metric_dfs(rows_pre, {"zero": 0, "one": 1}, ["zero", "one"])
        result_true = analyze_metric_df(
            df_pre,
            num_variations=2,
            metric=dataclasses.replace(
                COUNT_METRIC,
                main_metric_type="binomial",
            ),
            analysis=dataclasses.replace(
                DEFAULT_ANALYSIS, stats_engine="frequentist", difference_type="absolute"
            ),
        )
        # when we run use_covariate_as_response=True, we expect the variation means to still be returned
        # this is not done when calculating result_true
        result_true[0].variations[0].value = result[0].variations[0].value
        result_true[0].variations[1].value = result[0].variations[1].value
        self.assertEqual(
            result,
            result_true,
        )

    def test_use_covariate_as_response_ra_count(self):
        rows = RA_STATISTICS_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=RA_METRIC,
            analysis=dataclasses.replace(
                DEFAULT_ANALYSIS,
                stats_engine="frequentist",
                difference_type="absolute",
                use_covariate_as_response=True,
            ),
        )
        drop_cols = ["main_sum", "main_sum_squares", "main_covariate_sum_product"]
        mapping = {
            "covariate_sum": "main_sum",
            "covariate_sum_squares": "main_sum_squares",
        }
        rows_pre = (
            copy.deepcopy(RA_STATISTICS_DF)
            .drop(columns=drop_cols)
            .rename(columns=mapping)
        )
        df_pre = get_metric_dfs(rows_pre, {"zero": 0, "one": 1}, ["zero", "one"])
        result_true = analyze_metric_df(
            df_pre,
            num_variations=2,
            metric=COUNT_METRIC,
            analysis=dataclasses.replace(
                DEFAULT_ANALYSIS, stats_engine="frequentist", difference_type="absolute"
            ),
        )
        # when we run use_covariate_as_response=True, we expect the variation means to still be returned
        # this is not done when calculating result_true
        result_true[0].variations[0].value = result[0].variations[0].value
        result_true[0].variations[1].value = result[0].variations[1].value
        self.assertEqual(
            result,
            result_true,
        )

    def test_use_covariate_as_response_ra_ratio(self):
        rows = RATIO_RA_STATISTICS_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=RATIO_RA_METRIC,
            analysis=dataclasses.replace(
                DEFAULT_ANALYSIS,
                stats_engine="frequentist",
                difference_type="absolute",
                use_covariate_as_response=True,
            ),
        )

        drop_cols = [
            "main_sum",
            "main_sum_squares",
            "denominator_sum",
            "denominator_sum_squares",
            "main_covariate_sum_product",
            "main_denominator_sum_product",
            "main_post_denominator_pre_sum_product",
            "main_pre_denominator_post_sum_product",
            "denominator_post_denominator_pre_sum_product",
        ]
        mapping = {
            "covariate_sum": "main_sum",
            "covariate_sum_squares": "main_sum_squares",
            "denominator_pre_sum": "denominator_sum",
            "denominator_pre_sum_squares": "denominator_sum_squares",
            "main_pre_denominator_pre_sum_product": "main_denominator_sum_product",
        }
        rows_pre = (
            copy.deepcopy(RATIO_RA_STATISTICS_DF)
            .drop(columns=drop_cols)
            .rename(columns=mapping)
        )
        df_pre = get_metric_dfs(rows_pre, {"zero": 0, "one": 1}, ["zero", "one"])
        result_true = analyze_metric_df(
            df_pre,
            num_variations=2,
            metric=RATIO_METRIC,
            analysis=dataclasses.replace(
                DEFAULT_ANALYSIS, stats_engine="frequentist", difference_type="absolute"
            ),
        )
        # when we run use_covariate_as_response=True, we expect the variation means to still be returned
        # this is not done when calculating result_true
        result_true[0].variations[0].value = result[0].variations[0].value
        result_true[0].variations[1].value = result[0].variations[1].value
        result_true[0].variations[0].denominator = result[0].variations[0].denominator
        result_true[0].variations[1].denominator = result[0].variations[1].denominator

        self.assertEqual(
            result,
            result_true,
        )

        self.assertEqual(
            result,
            result_true,
        )

    def test_analyze_metric_df_ra_proportion(self):
        rows = RA_STATISTICS_DF.copy()
        # override default DF
        rows.drop(columns=["main_sum_squares", "covariate_sum_squares"], inplace=True)
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=dataclasses.replace(
                RA_METRIC,
                main_metric_type="binomial",
                covariate_metric_type="binomial",
            ),
            analysis=dataclasses.replace(DEFAULT_ANALYSIS, stats_engine="frequentist"),
        )

        # Test that metric mean is unadjusted
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].dimension, "All")
        self.assertEqual(round_(result[0].variations[0].cr), 0.099966678)
        self.assertEqual(round_(result[0].variations[0].stats.mean), 0.099966678)
        self.assertEqual(round_(result[0].variations[1].cr), 0.074)
        self.assertEqual(round_(result[0].variations[1].stats.mean), 0.074)
        if isinstance(result[0].variations[1], FrequentistVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].expected), -0.31620216)
            if result[0].variations[1].pValue is not None:
                self.assertEqual(round_(result[0].variations[1].pValue), 0.000000353)
            else:
                raise ValueError(
                    f"pValue is None for variation response: {result[0].variations[1]}"
                )
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )

    def test_analyze_metric_df_ratio_ra(self):
        rows = RATIO_RA_STATISTICS_DF
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=RATIO_RA_METRIC,
            analysis=dataclasses.replace(DEFAULT_ANALYSIS, stats_engine="frequentist"),
        )
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0].dimension, "All")
        self.assertEqual(round_(result[0].variations[0].cr), 0.713495487)
        self.assertEqual(round_(result[0].variations[0].stats.mean), 0.713495487)
        self.assertEqual(round_(result[0].variations[1].cr), 0.729754963)
        self.assertEqual(round_(result[0].variations[1].stats.mean), 0.729754963)
        if isinstance(result[0].variations[1], FrequentistVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].expected), -0.000701483)
            if result[0].variations[1].pValue is not None:
                self.assertEqual(round_(result[0].variations[1].pValue), 0.857710405)
            else:
                raise ValueError(
                    f"pValue is None for variation response: {result[0].variations[1]}"
                )


class TestAnalyzeMetricDfSequential(TestCase):
    def test_analyze_metric_df_sequential(self):
        rows = MULTI_DIMENSION_STATISTICS_DF
        df = get_metric_dfs(
            rows,
            {"zero": 0, "one": 1},
            ["zero", "one"],
        )
        result = analyze_metric_df(
            df,
            num_variations=2,
            metric=COUNT_METRIC,
            analysis=dataclasses.replace(
                DEFAULT_ANALYSIS,
                stats_engine="frequentist",
                sequential_testing_enabled=True,
                sequential_tuning_parameter=600,
            ),
        )

        self.assertEqual(len(result), 2)
        self.assertEqual(result[0].dimension, "one")
        self.assertEqual(round_(result[0].variations[0].cr), 2.7)
        self.assertEqual(round_(result[0].variations[1].cr), 2.5)
        if isinstance(result[0].variations[1], FrequentistVariationResponseIndividual):
            self.assertEqual(round_(result[0].variations[1].expected), -0.074074074)
            if result[0].variations[1].pValue is not None:
                self.assertEqual(round_(result[0].variations[1].pValue), 0.892332229)
            else:
                raise ValueError(
                    f"pValue is None for variation response: {result[0].variations[1]}"
                )
            if result[0].variations[1].ci[0] is not None:
                self.assertEqual(round_(result[0].variations[1].ci[0]), -0.233322085)
            else:
                raise ValueError(
                    f"ci[0] is None for variation response: {result[0].variations[1]}"
                )
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )

        result_bad_tuning = analyze_metric_df(
            df,
            num_variations=2,
            metric=COUNT_METRIC,
            analysis=dataclasses.replace(
                DEFAULT_ANALYSIS,
                stats_engine="frequentist",
                sequential_testing_enabled=True,
                sequential_tuning_parameter=1,
            ),
        )

        # Wider CI with lower tuning parameter to test it passes through
        if (
            isinstance(result[0].variations[1].ci[0], float)
            and isinstance(
                result[0].variations[1], FrequentistVariationResponseIndividual
            )
            and isinstance(
                result_bad_tuning[0].variations[1],
                FrequentistVariationResponseIndividual,
            )
            and isinstance(result_bad_tuning[0].variations[1].ci[0], float)
            and isinstance(
                result_bad_tuning[0].variations[1],
                FrequentistVariationResponseIndividual,
            )
        ):
            self.assertTrue(
                result[0].variations[1].ci[0] > result_bad_tuning[0].variations[1].ci[0]
            )
        else:
            raise TypeError(
                f"Unexpected variation response type: {type(result[0].variations[1])}"
            )


class TestProcessAnalysis(TestCase):
    def test_process_analysis_denominator(self):
        rows = RATIO_STATISTICS_DF
        result = process_analysis(
            rows,
            var_id_map={"zero": 0, "one": 1},
            metric=COUNT_METRIC,
            analysis=DEFAULT_ANALYSIS,
        )
        for res in result:
            for i, v in enumerate(res.variations):
                self.assertEqual(v.denominator, 510 if i == 0 else 500)

    def test_supplemental_results_have_no_effect_moments(self):
        result = process_analysis(
            RA_STATISTICS_DF,
            var_id_map={"zero": 0, "one": 1},
            metric=RA_METRIC,
            analysis=DEFAULT_ANALYSIS,
        )
        variation = result[0].variations[1]
        assert isinstance(variation, BayesianVariationResponse)
        assert variation.supplementalResults is not None
        unadjusted = variation.supplementalResults.cupedUnadjusted
        assert isinstance(unadjusted, BayesianVariationResponseIndividual)
        self.assertIsNotNone(variation.effectMoments)
        self.assertIsNone(unadjusted.effectMoments)


# Test data for 3-armed test with CUPED
THREE_ARMED_CUPED_DF = pd.DataFrame(
    [
        {
            "dimension": "All",
            "variation": "zero",
            "main_sum": 300,
            "main_sum_squares": 600,
            "covariate_sum": 210,
            "covariate_sum_squares": 415,
            "main_covariate_sum_product": -20,
            "users": 3001,
            "count": 3001,
        },
        {
            "dimension": "All",
            "variation": "one",
            "main_sum": 222,
            "main_sum_squares": 555,
            "covariate_sum": 120,
            "covariate_sum_squares": 405,
            "main_covariate_sum_product": -10,
            "users": 3000,
            "count": 3000,
        },
        {
            "dimension": "All",
            "variation": "two",
            "main_sum": 450,
            "main_sum_squares": 900,
            "covariate_sum": 300,
            "covariate_sum_squares": 600,
            "main_covariate_sum_product": -30,
            "users": 4000,
            "count": 4000,
        },
    ]
)


class TestThreeArmedCuped(TestCase):
    def test_three_armed_cuped_baseline_stats_hardcoded(self):
        """Test that in a 3-armed test with CUPED, BaselineResponse.stats matches hard-coded value."""
        rows = THREE_ARMED_CUPED_DF
        df = get_metric_dfs(
            rows, {"zero": 0, "one": 1, "two": 2}, ["zero", "one", "two"]
        )

        three_armed_analysis = dataclasses.replace(
            DEFAULT_ANALYSIS,
            var_names=["zero", "one", "two"],
            var_ids=["0", "1", "2"],
            weights=[1 / 3, 1 / 3, 1 / 3],
            stats_engine="frequentist",
        )

        result = analyze_metric_df(
            df,
            num_variations=3,
            metric=RA_METRIC,
            analysis=three_armed_analysis,
        )

        # Get baseline (0th variation) stats
        baseline_response = result[0].variations[0]
        self.assertIsInstance(baseline_response, BaselineResponse)

        # Hard-coded expected values for baseline stats
        expected_stats = MetricStats(
            users=3001,
            count=3001,
            stddev=0.434288923,  # Hard-coded: sqrt of variance from RegressionAdjustedStatistic
            mean=0.099966678,  # Hard-coded: main_sum / count = 300 / 3001
        )

        # Verify the stats object matches hard-coded values
        self.assertEqual(baseline_response.stats.users, expected_stats.users)
        self.assertEqual(baseline_response.stats.count, expected_stats.count)
        self.assertEqual(
            round_(baseline_response.stats.mean), round_(expected_stats.mean)
        )
        self.assertEqual(
            round_(baseline_response.stats.stddev), round_(expected_stats.stddev)
        )

        # Get variation 1 stats
        variation1_response = result[0].variations[1]
        self.assertIsInstance(
            variation1_response, FrequentistVariationResponseIndividual
        )

        # Hard-coded expected values for variation 1 stats
        expected_stats_v1 = MetricStats(
            users=3000,
            count=3000,
            stddev=0.423529598,  # Hard-coded: sqrt of variance from RegressionAdjustedStatistic
            mean=0.074,  # Hard-coded: main_sum / count = 222 / 3000
        )

        # Verify variation 1 stats match hard-coded values
        self.assertEqual(variation1_response.stats.users, expected_stats_v1.users)
        self.assertEqual(variation1_response.stats.count, expected_stats_v1.count)
        self.assertEqual(
            round_(variation1_response.stats.mean), round_(expected_stats_v1.mean)
        )
        self.assertEqual(
            round_(variation1_response.stats.stddev), round_(expected_stats_v1.stddev)
        )

        # Get variation 2 stats
        variation2_response = result[0].variations[2]
        self.assertIsInstance(
            variation2_response, FrequentistVariationResponseIndividual
        )

        # Hard-coded expected values for variation 2 stats
        expected_stats_v2 = MetricStats(
            users=4000,
            count=4000,
            stddev=0.458953951,  # Hard-coded: sqrt of variance from RegressionAdjustedStatistic
            mean=0.1125,  # Hard-coded: main_sum / count = 450 / 4000
        )

        # Verify variation 2 stats match hard-coded values
        self.assertEqual(variation2_response.stats.users, expected_stats_v2.users)
        self.assertEqual(variation2_response.stats.count, expected_stats_v2.count)
        self.assertEqual(
            round_(variation2_response.stats.mean), round_(expected_stats_v2.mean)
        )
        self.assertEqual(
            round_(variation2_response.stats.stddev), round_(expected_stats_v2.stddev)
        )

    def test_three_armed_cuped_baseline_stddev_different_from_no_cuped(self):
        """Test that baseline stddev is different when CUPED is on vs off."""
        rows = THREE_ARMED_CUPED_DF
        df = get_metric_dfs(
            rows, {"zero": 0, "one": 1, "two": 2}, ["zero", "one", "two"]
        )

        three_armed_analysis = dataclasses.replace(
            DEFAULT_ANALYSIS,
            var_names=["zero", "one", "two"],
            var_ids=["0", "1", "2"],
            weights=[1 / 3, 1 / 3, 1 / 3],
            stats_engine="frequentist",
        )

        # Run with CUPED on (mean_ra)
        result_cuped = analyze_metric_df(
            df,
            num_variations=3,
            metric=RA_METRIC,
            analysis=three_armed_analysis,
        )

        # Get baseline stats with CUPED
        baseline_stats_cuped = result_cuped[0].variations[0].stats

        # Run with CUPED off (mean)
        result_no_cuped = analyze_metric_df(
            df,
            num_variations=3,
            metric=COUNT_METRIC,
            analysis=three_armed_analysis,
        )

        # Get baseline stats without CUPED
        baseline_stats_no_cuped = result_no_cuped[0].variations[0].stats

        # NB: This behavior may not be always desired, but it is backwards compatible
        # We may want to have the stats either all be adjusted or unadjusted rather than
        # having the mean unadjusted and the stddev adjusted.

        # Verify that stddev is different (CUPED should reduce variance)
        self.assertNotEqual(
            round_(baseline_stats_cuped.stddev),
            round_(baseline_stats_no_cuped.stddev),
            "Baseline stddev should be different with CUPED on vs off",
        )

        # Verify that mean is the same (unadjusted mean should be the same)
        self.assertEqual(
            round_(baseline_stats_cuped.mean),
            round_(baseline_stats_no_cuped.mean),
            "Baseline mean should be the same (unadjusted mean)",
        )

        # Verify that users and count are the same
        self.assertEqual(baseline_stats_cuped.users, baseline_stats_no_cuped.users)
        self.assertEqual(baseline_stats_cuped.count, baseline_stats_no_cuped.count)

    # NB: This behavior may not be always desired, but it is backwards compatible
    def test_three_armed_cuped_baseline_stats_same_as_0_vs_2(self):
        """Test that baseline stats from 3-armed test match 0 vs 2 test, implying theta from 0 vs 2 is used."""
        rows = THREE_ARMED_CUPED_DF
        df = get_metric_dfs(
            rows, {"zero": 0, "one": 1, "two": 2}, ["zero", "one", "two"]
        )

        three_armed_analysis = dataclasses.replace(
            DEFAULT_ANALYSIS,
            var_names=["zero", "one", "two"],
            var_ids=["0", "1", "2"],
            weights=[1 / 3, 1 / 3, 1 / 3],
            stats_engine="frequentist",
        )

        # Run full 3-armed test with CUPED
        result_three_armed = analyze_metric_df(
            df,
            num_variations=3,
            metric=RA_METRIC,
            analysis=three_armed_analysis,
        )

        # Get baseline stats from 3-armed test
        baseline_stats_three_armed = result_three_armed[0].variations[0].stats

        # Now run 2-armed test with just 0 vs 2 (pretending variation 1 doesn't exist)
        # Rename "two" to "one" for the 2-armed test so var_id_map uses indices 0 and 1
        two_armed_analysis_02 = dataclasses.replace(
            DEFAULT_ANALYSIS,
            var_names=["zero", "one"],
            var_ids=["0", "1"],
            weights=[0.5, 0.5],
            stats_engine="frequentist",
        )

        # Filter to just variations 0 and 2, then rename "two" to "one"
        rows_02 = rows[rows["variation"].isin(["zero", "two"])].copy()
        rows_02.loc[rows_02["variation"] == "two", "variation"] = "one"
        df_02 = get_metric_dfs(rows_02, {"zero": 0, "one": 1}, ["zero", "one"])

        result_02 = analyze_metric_df(
            df_02,
            num_variations=2,
            metric=RA_METRIC,
            analysis=two_armed_analysis_02,
        )

        # Get baseline stats from 0 vs 2 test
        baseline_stats_02 = result_02[0].variations[0].stats

        # Verify baseline stats are the same (implying theta from 0 vs 2 is used)
        self.assertEqual(baseline_stats_three_armed.users, baseline_stats_02.users)
        self.assertEqual(baseline_stats_three_armed.count, baseline_stats_02.count)
        self.assertEqual(
            round_(baseline_stats_three_armed.mean),
            round_(baseline_stats_02.mean),
            "Baseline mean should be the same",
        )
        self.assertEqual(
            round_(baseline_stats_three_armed.stddev),
            round_(baseline_stats_02.stddev),
            "Baseline stddev should be the same, implying theta from 0 vs 2 comparison is used",
        )


class TestSubCount(TestCase):
    def test_sub_count_flows_into_metric_stats(self):
        """Cluster experiments carry a sub-unit count alongside cluster-grain users."""
        rows = pd.DataFrame(
            [
                {
                    "dimension": "All",
                    "variation": "zero",
                    "main_sum": 270,
                    "main_sum_squares": 848.79,
                    "users": 100,  # clusters (randomization unit)
                    "count": 100,
                    "sub_count": 540,  # sub-units (e.g. users) behind the clusters
                },
                {
                    "dimension": "All",
                    "variation": "one",
                    "main_sum": 300,
                    "main_sum_squares": 869,
                    "users": 120,
                    "count": 120,
                    "sub_count": 610,
                },
            ]
        )
        df = get_metric_dfs(rows, {"zero": 0, "one": 1}, ["zero", "one"])
        result = analyze_metric_df(
            df, num_variations=2, metric=COUNT_METRIC, analysis=DEFAULT_ANALYSIS
        )
        self.assertEqual(result[0].variations[0].stats.sub_count, 540)
        self.assertEqual(result[0].variations[1].stats.sub_count, 610)

    def test_sub_count_defaults_to_zero_when_absent(self):
        """Non-cluster experiments omit sub_count, which defaults to 0."""
        df = get_metric_dfs(
            MULTI_DIMENSION_STATISTICS_DF, {"zero": 0, "one": 1}, ["zero", "one"]
        )
        result = analyze_metric_df(
            df, num_variations=2, metric=COUNT_METRIC, analysis=DEFAULT_ANALYSIS
        )
        for dim in result:
            for variation in dim.variations:
                self.assertEqual(variation.stats.sub_count, 0)


# Sub-unit cluster mean metric: analyzed as a ratio (value total / sub-unit
# count per cluster), scalable by the sub-unit count.
CLUSTER_SUBUNIT_METRIC = MetricSettingsForStatsEngine(
    id="cluster_subunit_metric",
    name="cluster_subunit_metric",
    inverse=False,
    statistic_type="ratio",
    main_metric_type="count",
    denominator_metric_type="count",
    scale_by_sub_unit_count=True,
)

CLUSTER_SUBUNIT_ROWS = pd.DataFrame(
    [
        {
            "dimension": "All",
            "variation": "zero",
            "users": 100,  # clusters (randomization unit)
            "count": 100,
            "sub_count": 500,  # sub-units behind the clusters
            "main_sum": 200,
            "main_sum_squares": 600,
            "denominator_sum": 500,
            "denominator_sum_squares": 3000,
            "main_denominator_sum_product": 1200,
        },
        {
            "dimension": "All",
            "variation": "one",
            "users": 100,
            "count": 100,
            "sub_count": 520,
            "main_sum": 260,
            "main_sum_squares": 900,
            "denominator_sum": 520,
            "denominator_sum_squares": 3200,
            "main_denominator_sum_product": 1500,
        },
    ]
)


class TestScaledImpactSubUnitClusterPipeline(TestCase):
    def test_scaled_impact_uses_sub_unit_count(self):
        """End-to-end: a sub-unit cluster ratio metric scales by the total
        sub-unit count (1020) rather than the cluster count (200)."""
        frequentist = dataclasses.replace(DEFAULT_ANALYSIS, stats_engine="frequentist")
        absolute_analysis = dataclasses.replace(frequentist, difference_type="absolute")
        scaled_analysis = dataclasses.replace(frequentist, difference_type="scaled")

        df = get_metric_dfs(
            CLUSTER_SUBUNIT_ROWS, {"zero": 0, "one": 1}, ["zero", "one"]
        )
        absolute = analyze_metric_df(
            df.copy(),
            num_variations=2,
            metric=CLUSTER_SUBUNIT_METRIC,
            analysis=absolute_analysis,
        )
        scaled = analyze_metric_df(
            df.copy(),
            num_variations=2,
            metric=CLUSTER_SUBUNIT_METRIC,
            analysis=scaled_analysis,
        )

        absolute_var = cast(
            FrequentistVariationResponseIndividual, absolute[0].variations[1]
        )
        scaled_var = cast(
            FrequentistVariationResponseIndividual, scaled[0].variations[1]
        )
        absolute_expected = absolute_var.expected
        scaled_expected = scaled_var.expected
        self.assertIsNone(scaled_var.errorMessage)
        self.assertAlmostEqual(absolute_expected, 0.1)
        self.assertAlmostEqual(scaled_expected, absolute_expected * 1020)
        self.assertNotAlmostEqual(scaled_expected, absolute_expected * 200)


class TestNormalMixtureAnalysis(TestCase):
    # Relative-lift priors from the simulated example in issue #8000.
    components = [
        {"mean": 0, "stddev": sd, "weight": weight}
        for sd, weight in [
            (0.00000051, 0.344818),
            (0.000318, 0.258319),
            (0.000401, 0.035357),
            (0.000505, 0.000409),
            (0.004048, 0.297216),
            (0.005101, 0.013292),
            (0.012864, 0.006545),
            (0.032440, 0.034044),
            (0.040722, 0.010000),
        ]
    ]
    prior = {
        "type": "normalMixture",
        "version": "v1",
        "components": components,
        "minUsersPerVariation": 100000,
        "maxStandardError": 0.0102,
    }

    def analyze(
        self,
        prior=None,
        arms=((500000, 20), (500000, 20.3)),
        metric_settings=None,
        strata=None,
        bandit=False,
        **analysis_settings,
    ):
        rows = [
            {
                "variation": str(i),
                "dimension": "All",
                "dim_exp_stratum": str(stratum),
                "users": n,
                "count": n,
                "main_sum": n * mean,
                "main_sum_squares": (n - 1) * 60**2 + n * mean**2,
            }
            for stratum, stratum_arms in enumerate(strata or [arms])
            for i, (n, mean) in enumerate(stratum_arms)
        ]
        ids = list(dict.fromkeys(row["variation"] for row in rows))
        metric = dict(
            id="count",
            name="Count",
            statistic_type="mean",
            main_metric_type="count",
            business_metric_type=["goal"],
            **({"custom_prior": prior} if prior is not None else {}),
            **(metric_settings or {}),
        )
        analysis = dict(
            var_ids=ids,
            var_names=ids,
            weights=[1 / len(ids)] * len(ids),
            **analysis_settings,
        )
        data = {
            "metrics": {"count": metric},
            "analyses": [analysis],
            "query_results": [{"rows": rows, "metrics": ["count"]}],
        }
        if bandit:
            data["bandit_settings"] = {
                "var_names": ids,
                "var_ids": ids,
                "current_weights": analysis["weights"],
                "decision_metric": "count",
                "bandit_weights_seed": 42,
            }
        results, _ = process_experiment_results(data)
        analysis_result = dataclasses.asdict(results[0].analyses[0])
        self.assertIsNone(analysis_result["error"], analysis_result["traceback"])
        return analysis_result["dimensions"][0]["variations"][1:]

    def test_simulated_prior_through_serialization(self):
        (result,) = self.analyze(self.prior, metric_settings={"prior_proper": True})
        (raw,) = self.analyze()
        self.assertEqual(result["uplift"]["dist"], "normal_mixture")
        self.assertEqual(result["realizedSettings"]["customPriorVersion"], "v1")
        self.assertFalse(result["power"]["priorProper"])
        self.assertEqual(len(result["posteriorComponents"]), 9)
        self.assertAlmostEqual(
            result["posteriorComponents"][0]["weight"], 0.229, places=3
        )
        self.assertAlmostEqual(result["chanceToWin"], 0.760, places=3)
        np.testing.assert_allclose(result["ci"], [-0.000804, 0.019071], atol=2e-6)
        np.testing.assert_allclose(result["risk"], [0.003969, 0.0000806], atol=2e-6)
        self.assertEqual(result["power"], raw["power"])
        self.assertEqual(
            result["supplementalResults"]["flatPrior"],
            {k: v for k, v in raw.items() if k != "supplementalResults"},
        )
        self.assertEqual(raw["realizedSettings"], {"postStratificationApplied": False})
        self.assertNotIn("posteriorComponents", raw)

    def test_single_component_matches_gaussian(self):
        component = {"weight": 1, "mean": 0.002, "stddev": 0.006}
        for difference_type in ["relative", "absolute"]:
            for inverse in [False, True]:
                settings = {
                    "inverse": inverse,
                    "prior_proper": True,
                    "prior_mean": component["mean"],
                    "prior_stddev": component["stddev"],
                }
                kwargs = dict(metric_settings=settings, difference_type=difference_type)
                (gaussian,) = self.analyze(**kwargs)
                (mixture,) = self.analyze(
                    dict(self.prior, components=[component]), **kwargs
                )
                self.assertEqual(mixture["uplift"]["dist"], "normal_mixture")
                for key in ["expected", "ci", "risk", "chanceToWin"]:
                    np.testing.assert_allclose(mixture[key], gaussian[key], rtol=1e-10)
                self.assertAlmostEqual(
                    mixture["uplift"]["stddev"], gaussian["uplift"]["stddev"]
                )

    def test_absolute_prior_matches_stratified_control_population(self):
        component = {"weight": 1, "mean": 0.02, "stddev": 0.03}
        prior = dict(
            self.prior,
            components=[component],
            minUsersPerVariation=0,
            maxStandardError=None,
        )
        settings = dict(
            difference_type="absolute",
            post_stratification_enabled=True,
            strata=[[(90, 10), (10, 12)], [(10, 20), (90, 22)]],
        )
        (gaussian,) = self.analyze(
            metric_settings={
                "prior_proper": True,
                "prior_mean": 0.02,
                "prior_stddev": 0.03,
            },
            **settings,
        )
        (mixture,) = self.analyze(prior, **settings)
        self.assertTrue(mixture["realizedSettings"]["postStratificationApplied"])
        self.assertAlmostEqual(mixture["expected"], gaussian["expected"])
        self.assertAlmostEqual(
            mixture["uplift"]["stddev"], gaussian["uplift"]["stddev"]
        )

    def test_bandit_results_keep_the_standard_prior(self):
        self.assertEqual(
            self.analyze(self.prior, bandit=True), self.analyze(bandit=True)
        )

    def test_cutoff_and_zero_control_for_both_views(self):
        for difference_type in ["absolute", "relative"]:
            for cutoff, arms, reason in [
                (0.00602, ((500000, 20), (500000, 20.3)), "maxStandardError"),
                (0.0102, ((500000, 0), (500000, 0.3)), "zeroControlMean"),
            ]:
                kwargs = dict(
                    arms=arms,
                    difference_type=difference_type,
                    metric_settings={"prior_proper": True},
                )
                (raw,) = self.analyze(**kwargs)
                (skipped,) = self.analyze(
                    dict(self.prior, maxStandardError=cutoff), **kwargs
                )
                self.assertEqual(
                    skipped["realizedSettings"].pop("customPriorSkipped"), reason
                )
                self.assertEqual(skipped, raw)
            (applied,) = self.analyze(self.prior, difference_type=difference_type)
            self.assertIn("posteriorComponents", applied)

    def test_all_arms_must_meet_minimum(self):
        results = self.analyze(
            self.prior, arms=((500000, 20), (500000, 20.3), (99999, 20))
        )
        for result in results:
            self.assertEqual(
                result["realizedSettings"]["customPriorSkipped"], "minUsersPerVariation"
            )
            self.assertEqual(result["uplift"]["dist"], "normal")

    def test_ineligible_analyses(self):
        for settings, reason in [
            ({"stats_engine": "frequentist"}, "statsEngine"),
            ({"difference_type": "scaled"}, "differenceType"),
            ({"dimension": "country"}, "dimension"),
            ({"use_covariate_as_response": True}, "covariateAsResponse"),
        ]:
            (raw,) = self.analyze(**settings)
            (skipped,) = self.analyze(self.prior, **settings)
            self.assertEqual(
                skipped["realizedSettings"].pop("customPriorSkipped"), reason
            )
            self.assertEqual(skipped, raw)


if __name__ == "__main__":
    unittest_main()
