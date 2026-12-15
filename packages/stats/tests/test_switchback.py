import dataclasses
import operator
from functools import reduce
from typing import TypedDict
from unittest import TestCase, main as unittest_main

import numpy as np
import pandas as pd

from gbstats.bayesian.tests import (
    EffectBayesianABTest,
    EffectBayesianConfig,
    GaussianPrior,
)
from gbstats.frequentist.tests import FrequentistConfig, TwoSidedTTest
from gbstats.messages import NO_UNITS_IN_VARIATION_MESSAGE
from gbstats.gbstats import (
    decision_making_conditions,
    process_single_metric,
    variation_statistic_from_metric_row,
)
from gbstats.models.results import (
    FrequentistVariationResponse,
    FrequentistVariationResponseIndividual,
)
from gbstats.models.settings import (
    AnalysisSettingsForStatsEngine,
    MetricSettingsForStatsEngine,
)
from gbstats.models.statistics import (
    SwitchbackMeanStatistic,
    SwitchbackRatioStatistic,
)
from gbstats.models.tests import (
    PostStratificationSummary,
    StrataResultCount,
    pool_switchback_for_display,
    switchback_absolute_impact_factor,
    switchback_burn_correction_factor,
    switchback_moments_result,
)

DECIMALS = 8


class _MeanBlock(TypedDict):
    control_mean: float
    treatment_mean: float
    effect: float
    control_mean_cov: float
    treatment_mean_cov: float
    effect_cov: float
    effect_control_mean_cov: float


class _RatioBlock(TypedDict):
    numerator_control_mean: float
    numerator_treatment_mean: float
    numerator_effect: float
    denominator_control_mean: float
    denominator_treatment_mean: float
    denominator_effect: float
    numerator_control_mean_cov: float
    numerator_effect_cov: float
    denominator_control_mean_cov: float
    denominator_effect_cov: float
    numerator_effect_numerator_control_mean_cov: float
    numerator_control_mean_denominator_control_mean_cov: float
    numerator_control_mean_denominator_effect_cov: float
    numerator_effect_denominator_control_mean_cov: float
    numerator_effect_denominator_effect_cov: float
    denominator_effect_denominator_control_mean_cov: float


# A mean-type switchback estimator block (shared by both arm rows): control
# mean 10, effect 2 (so treatment mean 12), with a full 2x2 cluster-robust
# covariance of (control_mean, effect).
MEAN_BLOCK: _MeanBlock = {
    "control_mean": 10.0,
    "treatment_mean": 12.0,
    "effect": 2.0,
    "control_mean_cov": 0.5,
    "treatment_mean_cov": 0.6,
    "effect_cov": 0.8,
    "effect_control_mean_cov": 0.3,
}

# A ratio-type switchback estimator block: control ratio 4/8 = 0.5, treatment
# ratio 6/9 = 0.667. Per component SQL emits control mean, treatment mean, and
# effect (treatment - control = 2 for the numerator, 1 for the denominator),
# plus the joint 4x4 covariance over (num_control, num_effect, den_control,
# den_effect). Keys match the SwitchbackRatioStatistic / StrataResultRatio
# field names.
RATIO_BLOCK: _RatioBlock = {
    "numerator_control_mean": 4.0,
    "numerator_treatment_mean": 6.0,
    "numerator_effect": 2.0,
    "denominator_control_mean": 8.0,
    "denominator_treatment_mean": 9.0,
    "denominator_effect": 1.0,
    "numerator_control_mean_cov": 0.10,
    "numerator_effect_cov": 0.08,
    "denominator_control_mean_cov": 0.20,
    "denominator_effect_cov": 0.05,
    "numerator_effect_numerator_control_mean_cov": 0.01,
    "numerator_control_mean_denominator_control_mean_cov": 0.03,
    "numerator_control_mean_denominator_effect_cov": 0.005,
    "numerator_effect_denominator_control_mean_cov": 0.004,
    "numerator_effect_denominator_effect_cov": 0.006,
    "denominator_effect_denominator_control_mean_cov": 0.01,
}


def mean_stats(n=100, n_users=80, n_periods=10.0):
    return (
        SwitchbackMeanStatistic(
            n=n,
            n_users=n_users,
            n_periods=n_periods,
            is_baseline=True,
            **MEAN_BLOCK,
        ),
        SwitchbackMeanStatistic(
            n=n,
            n_users=n_users,
            n_periods=n_periods,
            is_baseline=False,
            **MEAN_BLOCK,
        ),
    )


def ratio_stats(n=100, n_users=80, n_periods=10.0):
    return (
        SwitchbackRatioStatistic(
            n=n,
            n_users=n_users,
            n_periods=n_periods,
            is_baseline=True,
            **RATIO_BLOCK,
        ),
        SwitchbackRatioStatistic(
            n=n,
            n_users=n_users,
            n_periods=n_periods,
            is_baseline=False,
            **RATIO_BLOCK,
        ),
    )


def bayesian(stats, difference_type, burn_in_prop=0.0, burn_out_prop=0.0):
    return EffectBayesianABTest(
        [stats],
        EffectBayesianConfig(
            difference_type=difference_type,
            prior_effect=GaussianPrior(mean=0, variance=1, proper=False),
            inverse=False,
            switchback_burn_in_prop=burn_in_prop,
            switchback_burn_out_prop=burn_out_prop,
        ),
    )


class TestSwitchbackMeanMoments(TestCase):
    def test_absolute_point_and_se(self):
        ctrl, trt = mean_stats()
        res = TwoSidedTTest(
            [(ctrl, trt)], FrequentistConfig(difference_type="absolute")
        )
        # The absolute effect / SE come straight from SQL, then the switchback
        # absolute-impact factor is applied. With no burn-in/out trimming the
        # factor is still the intrinsic half-time correction (= 2).
        factor = switchback_absolute_impact_factor(0.0, 0.0)
        self.assertAlmostEqual(
            res.moments_result.point_estimate,
            MEAN_BLOCK["effect"] * factor,
            places=DECIMALS,
        )
        self.assertAlmostEqual(
            res.moments_result.standard_error,
            np.sqrt(MEAN_BLOCK["effect_cov"]) * factor,
            places=DECIMALS,
        )

    def test_relative_point_and_se_delta_method(self):
        ctrl, trt = mean_stats()
        res = TwoSidedTTest(
            [(ctrl, trt)], FrequentistConfig(difference_type="relative")
        )
        cm, eff = MEAN_BLOCK["control_mean"], MEAN_BLOCK["effect"]
        # relative lift = effect / |control_mean|
        self.assertAlmostEqual(
            res.moments_result.point_estimate, eff / abs(cm), places=DECIMALS
        )
        # SE via the delta method on (control_mean, effect).
        nabla = np.array([-eff / cm**2, 1 / cm])
        cov = np.array(
            [
                [
                    MEAN_BLOCK["control_mean_cov"],
                    MEAN_BLOCK["effect_control_mean_cov"],
                ],
                [
                    MEAN_BLOCK["effect_control_mean_cov"],
                    MEAN_BLOCK["effect_cov"],
                ],
            ]
        )
        self.assertAlmostEqual(
            res.moments_result.standard_error,
            float(np.sqrt(nabla.dot(cov).dot(nabla))),
            places=DECIMALS,
        )

    def test_se_invariant_to_total_n(self):
        # The single-stratum post-stratification scaling must recover the SQL
        # variance regardless of the (display) cluster counts.
        factor = switchback_absolute_impact_factor(0.0, 0.0)
        for n_users in (10, 100, 5000):
            ctrl, trt = mean_stats(n_users=n_users)
            res = TwoSidedTTest(
                [(ctrl, trt)], FrequentistConfig(difference_type="absolute")
            )
            self.assertAlmostEqual(
                res.moments_result.standard_error,
                np.sqrt(MEAN_BLOCK["effect_cov"]) * factor,
                places=DECIMALS,
            )

    def test_pairwise_sample_size_is_distinct_users(self):
        # The reported sample size must be the distinct clustering-unit count
        # (shared across arms), not the sum of per-arm (unit, period) counts.
        ctrl, trt = mean_stats(n=100, n_users=73)
        res = TwoSidedTTest(
            [(ctrl, trt)], FrequentistConfig(difference_type="absolute")
        )
        self.assertEqual(res.moments_result.pairwise_sample_size, 73)
        rc, rt = ratio_stats(n=100, n_users=73)
        res_ratio = TwoSidedTTest(
            [(rc, rt)], FrequentistConfig(difference_type="absolute")
        )
        self.assertEqual(res_ratio.moments_result.pairwise_sample_size, 73)

    def test_display_means(self):
        ctrl, trt = mean_stats()
        self.assertAlmostEqual(ctrl.unadjusted_mean, 10.0, places=DECIMALS)
        self.assertAlmostEqual(trt.unadjusted_mean, 12.0, places=DECIMALS)

    def test_both_engines_agree_on_point(self):
        for diff in ("absolute", "relative"):
            stats = mean_stats()
            freq = TwoSidedTTest([stats], FrequentistConfig(difference_type=diff))
            bayes = bayesian(stats, diff)
            self.assertAlmostEqual(
                freq.compute_result().expected,
                bayes.moments_result.point_estimate,
                places=DECIMALS,
            )


class TestSwitchbackDegreesOfFreedom(TestCase):
    def test_mean_dof_uses_independent_units(self):
        # Four regions over 100 balanced periods: 200 unit-period rows per arm.
        # Welch on those rows has about 398 df. The cluster-robust reference
        # has one df per region, minus one.
        ctrl, trt = mean_stats(n=200, n_users=4, n_periods=100)
        test = TwoSidedTTest(
            [(ctrl, trt)], FrequentistConfig(difference_type="absolute")
        )
        self.assertEqual(test.dof, 3)
        # The observation count stays the display sample size.
        self.assertEqual(ctrl.n, 200)
        self.assertEqual(trt.n, 200)

        longer = TwoSidedTTest(
            [mean_stats(n=2000, n_users=4, n_periods=1000)],
            FrequentistConfig(difference_type="absolute"),
        )
        self.assertEqual(longer.dof, 3)

    def test_ratio_dof_uses_independent_units(self):
        rc, rt = ratio_stats(n=200, n_users=4, n_periods=100)
        test = TwoSidedTTest([(rc, rt)], FrequentistConfig(difference_type="absolute"))
        self.assertEqual(test.dof, 3)
        self.assertEqual(rc.n, 200)
        self.assertEqual(rt.n, 200)


class TestSwitchbackRatioMoments(TestCase):
    def test_absolute_point(self):
        rc, rt = ratio_stats()
        res = TwoSidedTTest([(rc, rt)], FrequentistConfig(difference_type="absolute"))
        # Raw treatment-minus-control ratio difference, scaled by the intrinsic
        # (no-trim) switchback absolute-impact factor.
        factor = switchback_absolute_impact_factor(0.0, 0.0)
        expected = factor * (
            RATIO_BLOCK["numerator_treatment_mean"]
            / RATIO_BLOCK["denominator_treatment_mean"]
            - RATIO_BLOCK["numerator_control_mean"]
            / RATIO_BLOCK["denominator_control_mean"]
        )
        self.assertAlmostEqual(
            res.moments_result.point_estimate, expected, places=DECIMALS
        )
        self.assertGreater(res.moments_result.standard_error, 0)

    def test_absolute_se_delta_method(self):
        # Independently reconstruct the absolute SE via the delta method on the
        # effect basis (num_control, num_effect, den_control, den_effect). The
        # single-stratum scaling recovers these raw per-unit (co)variances, so
        # Var = nabla^T Sigma nabla with Sigma taken straight from RATIO_BLOCK.
        rc, rt = ratio_stats()
        res = TwoSidedTTest([(rc, rt)], FrequentistConfig(difference_type="absolute"))
        b = RATIO_BLOCK
        nc = b["numerator_control_mean"]
        ne = b["numerator_effect"]
        dc = b["denominator_control_mean"]
        de = b["denominator_effect"]
        cov = np.array(
            [
                [
                    b["numerator_control_mean_cov"],
                    b["numerator_effect_numerator_control_mean_cov"],
                    b["numerator_control_mean_denominator_control_mean_cov"],
                    b["numerator_control_mean_denominator_effect_cov"],
                ],
                [
                    b["numerator_effect_numerator_control_mean_cov"],
                    b["numerator_effect_cov"],
                    b["numerator_effect_denominator_control_mean_cov"],
                    b["numerator_effect_denominator_effect_cov"],
                ],
                [
                    b["numerator_control_mean_denominator_control_mean_cov"],
                    b["numerator_effect_denominator_control_mean_cov"],
                    b["denominator_control_mean_cov"],
                    b["denominator_effect_denominator_control_mean_cov"],
                ],
                [
                    b["numerator_control_mean_denominator_effect_cov"],
                    b["numerator_effect_denominator_effect_cov"],
                    b["denominator_effect_denominator_control_mean_cov"],
                    b["denominator_effect_cov"],
                ],
            ]
        )
        # g_abs = (nc + ne) / (dc + de) - nc / dc; gradient in (nc, ne, dc, de).
        t_num, t_den = nc + ne, dc + de
        nabla = np.array(
            [
                1 / t_den - 1 / dc,
                1 / t_den,
                -t_num / t_den**2 + nc / dc**2,
                -t_num / t_den**2,
            ]
        )
        factor = switchback_absolute_impact_factor(0.0, 0.0)
        self.assertAlmostEqual(
            res.moments_result.standard_error,
            factor * float(np.sqrt(nabla.dot(cov).dot(nabla))),
            places=DECIMALS,
        )

    def test_relative_point(self):
        rc, rt = ratio_stats()
        res = TwoSidedTTest([(rc, rt)], FrequentistConfig(difference_type="relative"))
        control_ratio = (
            RATIO_BLOCK["numerator_control_mean"]
            / RATIO_BLOCK["denominator_control_mean"]
        )
        treatment_ratio = (
            RATIO_BLOCK["numerator_treatment_mean"]
            / RATIO_BLOCK["denominator_treatment_mean"]
        )
        self.assertAlmostEqual(
            res.moments_result.point_estimate,
            treatment_ratio / control_ratio - 1,
            places=DECIMALS,
        )

    def test_display_means(self):
        rc, rt = ratio_stats()
        self.assertAlmostEqual(rc.unadjusted_mean, 0.5, places=DECIMALS)
        self.assertAlmostEqual(rt.unadjusted_mean, 6.0 / 9.0, places=DECIMALS)

    def test_both_engines_agree_on_point(self):
        for diff in ("absolute", "relative"):
            stats = ratio_stats()
            freq = TwoSidedTTest([stats], FrequentistConfig(difference_type=diff))
            bayes = bayesian(stats, diff)
            self.assertAlmostEqual(
                freq.compute_result().expected,
                bayes.moments_result.point_estimate,
                places=DECIMALS,
            )


class TestSwitchbackAbsoluteImpactFactor(TestCase):
    def test_no_trim_is_two(self):
        self.assertAlmostEqual(
            switchback_absolute_impact_factor(0.0, 0.0), 2.0, places=DECIMALS
        )

    def test_active_fraction_adds_back_trimmed_data(self):
        # active fraction = 1 - 0.1 - 0.05 = 0.85 -> 2 / 0.85
        self.assertAlmostEqual(
            switchback_absolute_impact_factor(0.1, 0.05),
            2.0 / 0.85,
            places=DECIMALS,
        )

    def test_capped_at_four_at_the_validators_50pct_ceiling(self):
        # each capped at 25% of the period -> active fraction 0.5 -> factor 4
        self.assertAlmostEqual(
            switchback_absolute_impact_factor(0.25, 0.25), 4.0, places=DECIMALS
        )

    def test_degenerate_active_fraction_raises(self):
        # Validators keep the active fraction positive; a non-positive active
        # fraction is degenerate and raises rather than silently rescaling.
        with self.assertRaises(ValueError):
            switchback_absolute_impact_factor(0.5, 0.5)
        with self.assertRaises(ValueError):
            switchback_absolute_impact_factor(0.7, 0.5)

    def test_burn_correction_is_the_non_half_time_part(self):
        # The burn correction (1 / active_fraction) is exactly the absolute
        # impact factor without the intrinsic x2 half-time design correction.
        self.assertAlmostEqual(
            switchback_burn_correction_factor(0.0, 0.0), 1.0, places=DECIMALS
        )
        self.assertAlmostEqual(
            switchback_burn_correction_factor(0.1, 0.05), 1.0 / 0.85, places=DECIMALS
        )
        self.assertAlmostEqual(
            switchback_absolute_impact_factor(0.1, 0.05),
            2.0 * switchback_burn_correction_factor(0.1, 0.05),
            places=DECIMALS,
        )


class TestSwitchbackAbsoluteImpactScaling(TestCase):
    # burn-in/out props -> factor = 2 / (1 - 0.1 - 0.1) = 2.5
    BURN_IN_PROP = 0.1
    BURN_OUT_PROP = 0.1
    FACTOR = 2.5

    def _config(self, difference_type):
        return FrequentistConfig(
            difference_type=difference_type,
            switchback_burn_in_prop=self.BURN_IN_PROP,
            switchback_burn_out_prop=self.BURN_OUT_PROP,
        )

    def test_factor_matches_the_props(self):
        self.assertAlmostEqual(
            switchback_absolute_impact_factor(self.BURN_IN_PROP, self.BURN_OUT_PROP),
            self.FACTOR,
            places=DECIMALS,
        )

    def test_absolute_point_and_se_scale_by_factor_mean(self):
        ctrl, trt = mean_stats()
        res = TwoSidedTTest([(ctrl, trt)], self._config("absolute"))
        self.assertAlmostEqual(
            res.moments_result.point_estimate,
            MEAN_BLOCK["effect"] * self.FACTOR,
            places=DECIMALS,
        )
        self.assertAlmostEqual(
            res.moments_result.standard_error,
            np.sqrt(MEAN_BLOCK["effect_cov"]) * self.FACTOR,
            places=DECIMALS,
        )

    def test_relative_lift_is_unscaled_mean(self):
        cm, eff = MEAN_BLOCK["control_mean"], MEAN_BLOCK["effect"]
        unscaled = TwoSidedTTest(
            [mean_stats()], FrequentistConfig(difference_type="relative")
        )
        scaled = TwoSidedTTest([mean_stats()], self._config("relative"))
        # Relative lift (and its SE) must be identical with or without trimming.
        self.assertAlmostEqual(
            scaled.moments_result.point_estimate, eff / abs(cm), places=DECIMALS
        )
        self.assertAlmostEqual(
            scaled.moments_result.point_estimate,
            unscaled.moments_result.point_estimate,
            places=DECIMALS,
        )
        self.assertAlmostEqual(
            scaled.moments_result.standard_error,
            unscaled.moments_result.standard_error,
            places=DECIMALS,
        )

    def test_absolute_point_scales_by_factor_ratio(self):
        # Compare against the no-trim (intrinsic-factor) result: increasing the
        # burn-in/out props inflates both point and SE by FACTOR / 2.
        base = TwoSidedTTest(
            [ratio_stats()], FrequentistConfig(difference_type="absolute")
        )
        scaled = TwoSidedTTest([ratio_stats()], self._config("absolute"))
        ratio = self.FACTOR / switchback_absolute_impact_factor(0.0, 0.0)
        self.assertAlmostEqual(
            scaled.moments_result.point_estimate,
            base.moments_result.point_estimate * ratio,
            places=DECIMALS,
        )
        self.assertAlmostEqual(
            scaled.moments_result.standard_error,
            base.moments_result.standard_error * ratio,
            places=DECIMALS,
        )

    def test_both_engines_agree_on_scaled_point(self):
        for diff in ("absolute", "relative"):
            stats = mean_stats()
            freq = TwoSidedTTest([stats], self._config(diff))
            bayes = bayesian(
                stats,
                diff,
                burn_in_prop=self.BURN_IN_PROP,
                burn_out_prop=self.BURN_OUT_PROP,
            )
            self.assertAlmostEqual(
                freq.compute_result().expected,
                bayes.moments_result.point_estimate,
                places=DECIMALS,
            )


class TestSwitchbackFromMetricRow(TestCase):
    def _metric(self, statistic_type):
        return MetricSettingsForStatsEngine(
            id="m",
            name="m",
            inverse=False,
            statistic_type=statistic_type,
            main_metric_type="count",
        )

    def test_builds_mean_statistic(self):
        row = pd.Series(
            {
                "baseline_users": 100,
                "baseline_n_clusters": 73,
                "baseline_n_periods": 12.0,
                "baseline_control_mean": 10.0,
                "baseline_treatment_mean": 12.0,
                "baseline_effect": 2.0,
                "baseline_control_mean_cov": 0.5,
                "baseline_treatment_mean_cov": 0.6,
                "baseline_effect_cov": 0.8,
                "baseline_effect_control_mean_cov": 0.3,
            }
        )
        stat = variation_statistic_from_metric_row(
            row, "baseline", self._metric("switchback_mean")
        )
        assert isinstance(stat, SwitchbackMeanStatistic)
        self.assertTrue(stat.is_baseline)
        self.assertEqual(stat.n, 100)
        self.assertEqual(stat.n_users, 73)
        self.assertAlmostEqual(stat.n_periods, 12.0, places=DECIMALS)
        self.assertAlmostEqual(stat.effect, 2.0, places=DECIMALS)
        self.assertAlmostEqual(stat.unadjusted_mean, 10.0, places=DECIMALS)

    def test_builds_ratio_statistic(self):
        # Column names now match the statistic field names 1:1, so the SQL row
        # keys are just the prefixed field names.
        row = pd.Series({f"v1_{k}": v for k, v in RATIO_BLOCK.items()})
        row["v1_users"] = 100
        row["v1_n_clusters"] = 73
        row["v1_n_periods"] = 12.0
        stat = variation_statistic_from_metric_row(
            row, "v1", self._metric("switchback_ratio")
        )
        assert isinstance(stat, SwitchbackRatioStatistic)
        self.assertFalse(stat.is_baseline)
        self.assertEqual(stat.n, 100)
        self.assertEqual(stat.n_users, 73)
        self.assertAlmostEqual(stat.n_periods, 12.0, places=DECIMALS)
        self.assertAlmostEqual(stat.unadjusted_mean, 6.0 / 9.0, places=DECIMALS)


# Two user-scoped dimension strata for a user-randomized switchback overall:
# "us" (80 units, effect 2) and "eu" (20 units, effect 4).
MEAN_STRATA = [
    dict(
        n_users=80,
        control_mean=10.0,
        treatment_mean=12.0,
        effect=2.0,
        control_mean_cov=0.5,
        treatment_mean_cov=0.6,
        effect_cov=0.8,
        effect_control_mean_cov=0.3,
    ),
    dict(
        n_users=20,
        control_mean=20.0,
        treatment_mean=24.0,
        effect=4.0,
        control_mean_cov=0.4,
        treatment_mean_cov=0.5,
        effect_cov=0.9,
        effect_control_mean_cov=0.2,
    ),
]


def _mean_stratum_stat(block, is_baseline, n_periods=10.0):
    return SwitchbackMeanStatistic(
        n=block["n_users"],
        n_users=block["n_users"],
        n_periods=n_periods,
        is_baseline=is_baseline,
        control_mean=block["control_mean"],
        treatment_mean=block["treatment_mean"],
        effect=block["effect"],
        control_mean_cov=block["control_mean_cov"],
        treatment_mean_cov=block["treatment_mean_cov"],
        effect_cov=block["effect_cov"],
        effect_control_mean_cov=block["effect_control_mean_cov"],
    )


class TestSwitchbackPostStratifiedOverall(TestCase):
    def _variation_strata(self):
        return [_mean_stratum_stat(b, is_baseline=False) for b in MEAN_STRATA]

    def test_single_stratum_is_not_post_stratification(self):
        res = switchback_moments_result(
            [_mean_stratum_stat(MEAN_STRATA[0], is_baseline=False)], relative=False
        )
        self.assertFalse(res.post_stratification_applied)

    def test_multiple_strata_flag_post_stratification(self):
        res = switchback_moments_result(self._variation_strata(), relative=False)
        self.assertTrue(res.post_stratification_applied)
        self.assertEqual(res.pairwise_sample_size, 100)

    def test_absolute_point_is_factor_times_nu_weighted_effect(self):
        total = sum(b["n_users"] for b in MEAN_STRATA)
        nu_weighted_effect = sum(
            b["n_users"] / total * b["effect"] for b in MEAN_STRATA
        )
        factor = switchback_absolute_impact_factor(0.0, 0.0)
        res = switchback_moments_result(self._variation_strata(), relative=False)
        self.assertAlmostEqual(
            res.point_estimate, factor * nu_weighted_effect, places=DECIMALS
        )

    def test_se_matches_post_stratification_summary_with_cov_scaling(self):
        # Independently build the reference post-stratification summary in the
        # cov = Var * n_users convention, confirming switchback_moments_result's
        # scaling + absolute-impact factor wiring.
        reference = PostStratificationSummary(
            [
                StrataResultCount(
                    n=int(b["n_users"]),
                    effect=b["effect"],
                    control_mean=b["control_mean"],
                    effect_cov=b["effect_cov"] * b["n_users"],
                    control_mean_cov=b["control_mean_cov"] * b["n_users"],
                    effect_control_mean_cov=b["effect_control_mean_cov"] * b["n_users"],
                    error_message=None,
                )
                for b in MEAN_STRATA
            ],
            relative=False,
        ).compute_result()
        factor = switchback_absolute_impact_factor(0.0, 0.0)
        res = switchback_moments_result(self._variation_strata(), relative=False)
        self.assertAlmostEqual(
            res.standard_error, reference.standard_error * factor, places=DECIMALS
        )

    def test_display_pooling_matches_reported_effect(self):
        total = sum(b["n_users"] for b in MEAN_STRATA)
        nu_control = sum(b["n_users"] / total * b["control_mean"] for b in MEAN_STRATA)
        nu_effect = sum(b["n_users"] / total * b["effect"] for b in MEAN_STRATA)
        baseline = pool_switchback_for_display(
            [_mean_stratum_stat(b, is_baseline=True) for b in MEAN_STRATA],
            is_baseline=True,
        )
        variation = pool_switchback_for_display(
            self._variation_strata(), is_baseline=False
        )
        self.assertEqual(variation.n_users, total)
        self.assertAlmostEqual(baseline.unadjusted_mean, nu_control, places=DECIMALS)
        # Displayed treatment minus control equals the (un-scaled) reported
        # effect, so the displayed lift matches the post-stratified estimate.
        self.assertAlmostEqual(
            variation.unadjusted_mean - baseline.unadjusted_mean,
            nu_effect,
            places=DECIMALS,
        )


def _switchback_mean_metric(compute_uncapped_metric=False):
    return MetricSettingsForStatsEngine(
        id="m",
        name="m",
        inverse=False,
        statistic_type="switchback_mean",
        main_metric_type="count",
        compute_uncapped_metric=compute_uncapped_metric,
    )


def _switchback_analysis(
    dimension="", is_cluster_experiment=False, post_stratification_enabled=False
):
    return AnalysisSettingsForStatsEngine(
        var_names=["Control", "Variation 1"],
        var_ids=["0", "1"],
        weights=[0.5, 0.5],
        baseline_index=0,
        dimension=dimension,
        stats_engine="frequentist",
        p_value_corrected=False,
        sequential_testing_enabled=False,
        sequential_tuning_parameter=5000.0,
        difference_type="relative",
        phase_length_days=30.0,
        alpha=0.05,
        max_dimensions=20,
        traffic_percentage=1.0,
        num_goal_metrics=1,
        one_sided_intervals=False,
        is_switchback=True,
        is_cluster_experiment=is_cluster_experiment,
        post_stratification_enabled=post_stratification_enabled,
    )


def _mean_rows(dim_col):
    rows = []
    for region, block in zip(("us", "eu"), MEAN_STRATA):
        for variation in ("0", "1"):
            row = {
                "variation": variation,
                dim_col: region,
                "users": block["n_users"],
                "n_clusters": block["n_users"],
                "n_periods": 10.0,
                "main_sum": block["control_mean"] * block["n_users"],
                "control_mean": block["control_mean"],
                "treatment_mean": block["treatment_mean"],
                "effect": block["effect"],
                "control_mean_cov": block["control_mean_cov"],
                "treatment_mean_cov": block["treatment_mean_cov"],
                "effect_cov": block["effect_cov"],
                "effect_control_mean_cov": block["effect_control_mean_cov"],
            }
            rows.append(row)
    return rows


class TestSwitchbackOverallGuard(TestCase):
    def test_user_switchback_overall_post_stratifies_dim_unit(self):
        results = process_single_metric(
            rows=_mean_rows("dim_unit_region"),  # type: ignore
            metric=_switchback_mean_metric(),
            analyses=[_switchback_analysis(post_stratification_enabled=True)],
        )
        analysis_result = results.analyses[0]
        self.assertIsNone(analysis_result.error)
        self.assertEqual(len(analysis_result.dimensions), 1)
        dim = analysis_result.dimensions[0]
        self.assertEqual(dim.dimension, "")
        variation = dim.variations[1]
        assert isinstance(variation, FrequentistVariationResponse)
        self.assertTrue(variation.realizedSettings.postStratificationApplied)

    def test_user_switchback_overall_post_stratifies_dim_exp(self):
        # Exposure-query dimensions are broadcast to each unit's global first
        # exposure in SQL, so they are single-valued per unit and post-stratify
        # into the overall exactly like user (dim_unit_) dimensions.
        results = process_single_metric(
            rows=_mean_rows("dim_exp_region"),  # type: ignore
            metric=_switchback_mean_metric(),
            analyses=[_switchback_analysis(post_stratification_enabled=True)],
        )
        analysis_result = results.analyses[0]
        self.assertIsNone(analysis_result.error)
        self.assertEqual(len(analysis_result.dimensions), 1)
        dim = analysis_result.dimensions[0]
        self.assertEqual(dim.dimension, "")
        variation = dim.variations[1]
        assert isinstance(variation, FrequentistVariationResponse)
        self.assertTrue(variation.realizedSettings.postStratificationApplied)

    def test_cluster_switchback_overall_rejects_dim_unit_rows(self):
        # A cluster switchback must run its overall as a dimensionless query so
        # the single cluster-robust block is reported as-is. Combining disjoint
        # strata here would only be valid if the dimension were nested within
        # the clustering unit (it generally is not for a sub-unit dimension like
        # browser), so dimension-bearing rows on the overall are rejected rather
        # than silently folded with sum_k w_k^2 Sigma_k.
        results = process_single_metric(
            rows=_mean_rows("dim_unit_region"),  # type: ignore
            metric=_switchback_mean_metric(),
            analyses=[
                _switchback_analysis(
                    is_cluster_experiment=True,
                    post_stratification_enabled=False,
                )
            ],
        )
        analysis_result = results.analyses[0]
        self.assertIsNotNone(analysis_result.error)
        assert analysis_result.error is not None
        self.assertIn("parent query must be dimensionless", analysis_result.error)

    def test_cluster_switchback_overall_accepts_dimensionless_rows(self):
        # The production path: the parent query is dimensionless, so the engine
        # receives a single cluster-robust block and reports it without any
        # cross-strata combine.
        rows = [
            {
                "variation": variation,
                "users": MEAN_STRATA[0]["n_users"],
                "n_clusters": MEAN_STRATA[0]["n_users"],
                "n_periods": 10.0,
                "main_sum": MEAN_STRATA[0]["control_mean"] * MEAN_STRATA[0]["n_users"],
                "control_mean": MEAN_STRATA[0]["control_mean"],
                "treatment_mean": MEAN_STRATA[0]["treatment_mean"],
                "effect": MEAN_STRATA[0]["effect"],
                "control_mean_cov": MEAN_STRATA[0]["control_mean_cov"],
                "treatment_mean_cov": MEAN_STRATA[0]["treatment_mean_cov"],
                "effect_cov": MEAN_STRATA[0]["effect_cov"],
                "effect_control_mean_cov": MEAN_STRATA[0]["effect_control_mean_cov"],
            }
            for variation in ("0", "1")
        ]
        results = process_single_metric(
            rows=rows,  # type: ignore
            metric=_switchback_mean_metric(),
            analyses=[
                _switchback_analysis(
                    is_cluster_experiment=True,
                    post_stratification_enabled=False,
                )
            ],
        )
        analysis_result = results.analyses[0]
        self.assertIsNone(analysis_result.error)
        self.assertEqual(len(analysis_result.dimensions), 1)
        dim = analysis_result.dimensions[0]
        self.assertEqual(dim.dimension, "")
        variation = dim.variations[1]
        assert isinstance(variation, FrequentistVariationResponse)
        self.assertFalse(variation.realizedSettings.postStratificationApplied)

        reference = switchback_moments_result(
            [_mean_stratum_stat(MEAN_STRATA[0], is_baseline=False)],
            relative=True,
            post_stratify=False,
        )
        self.assertAlmostEqual(
            variation.expected, reference.point_estimate, places=DECIMALS
        )


class TestSwitchbackUncappedSupplemental(TestCase):
    """A capped switchback metric emits a parallel uncapped estimator block
    (columns suffixed `_uncapped`); replace_with_uncapped swaps those into the
    base estimator fields for the Uncapped supplemental result, so it reflects
    the real uncapped values rather than repeating the capped estimate."""

    def _dimensionless_rows(self, uncapped_differs):
        # One (control, treatment) pair, no dimension column -> single stratum.
        # A capped metric (compute_uncapped_metric=True) always carries the
        # `_uncapped` twins from SQL; `uncapped_differs` chooses whether they
        # differ from the capped values.
        block = MEAN_STRATA[0]
        rows = []
        for variation in ("0", "1"):
            row = {
                "variation": variation,
                "users": block["n_users"],
                "n_clusters": block["n_users"],
                "n_periods": 10.0,
                "main_sum": block["control_mean"] * block["n_users"],
                "control_mean": block["control_mean"],
                "treatment_mean": block["treatment_mean"],
                "effect": block["effect"],
                "control_mean_cov": block["control_mean_cov"],
                "treatment_mean_cov": block["treatment_mean_cov"],
                "effect_cov": block["effect_cov"],
                "effect_control_mean_cov": block["effect_control_mean_cov"],
            }
            # Distinct uncapped values: larger effect and wider variance, as
            # uncapping typically restores outlier influence.
            bump = 3.0 if uncapped_differs else 0.0
            cov_scale = 4.0 if uncapped_differs else 1.0
            row.update(
                control_mean_uncapped=block["control_mean"],
                treatment_mean_uncapped=block["treatment_mean"] + bump,
                effect_uncapped=block["effect"] + bump,
                control_mean_cov_uncapped=block["control_mean_cov"],
                treatment_mean_cov_uncapped=block["treatment_mean_cov"],
                effect_cov_uncapped=block["effect_cov"] * cov_scale,
                effect_control_mean_cov_uncapped=block["effect_control_mean_cov"],
            )
            rows.append(row)
        return rows

    def _variation(self, results):
        analysis_result = results.analyses[0]
        self.assertIsNone(analysis_result.error)
        dim = analysis_result.dimensions[0]
        variation = dim.variations[1]
        assert isinstance(variation, FrequentistVariationResponse)
        return variation

    def test_uncapped_result_reflects_uncapped_columns(self):
        results = process_single_metric(
            rows=self._dimensionless_rows(uncapped_differs=True),  # type: ignore
            metric=_switchback_mean_metric(compute_uncapped_metric=True),
            analyses=[_switchback_analysis(post_stratification_enabled=True)],
        )
        variation = self._variation(results)
        supplemental = variation.supplementalResults
        assert supplemental is not None
        uncapped = supplemental.uncapped
        assert isinstance(uncapped, FrequentistVariationResponseIndividual)
        # The uncapped effect (5) differs from the capped effect (2), so the
        # swap took effect rather than repeating the capped estimate.
        self.assertNotAlmostEqual(
            uncapped.expected, variation.expected, places=DECIMALS
        )
        # And it matches an estimate built directly from the uncapped block.
        block = MEAN_STRATA[0]
        uncapped_block_effect = (block["effect"] + 3.0) / block["control_mean"]
        self.assertAlmostEqual(uncapped.expected, uncapped_block_effect, places=4)

    def test_uncapped_result_matches_capped_when_columns_equal(self):
        # When the uncapped columns equal the capped ones (e.g. nothing was
        # actually capped) the supplemental equals the capped estimate: the
        # swap is a value-preserving no-op, not a zeroing-out.
        results = process_single_metric(
            rows=self._dimensionless_rows(uncapped_differs=False),  # type: ignore
            metric=_switchback_mean_metric(compute_uncapped_metric=True),
            analyses=[_switchback_analysis(post_stratification_enabled=True)],
        )
        variation = self._variation(results)
        supplemental = variation.supplementalResults
        assert supplemental is not None
        uncapped = supplemental.uncapped
        assert isinstance(uncapped, FrequentistVariationResponseIndividual)
        self.assertAlmostEqual(uncapped.expected, variation.expected, places=DECIMALS)


class TestSwitchbackIndependentStratumCombine(TestCase):
    """Folding disjoint strata (post_stratify=False, always for cluster
    switchbacks) must combine the independent mean estimators as
    sum_k w_k^2 Sigma_k, not the mixture law of total covariance
    (sum_k w_k Sigma_k + between-strata spread of the means)."""

    def test_mean_add_uses_squared_weight_covariance(self):
        combined = reduce(
            operator.add,
            [_mean_stratum_stat(b, is_baseline=False) for b in MEAN_STRATA],
        )
        total = sum(b["n_users"] for b in MEAN_STRATA)
        w = [b["n_users"] / total for b in MEAN_STRATA]
        for attr in (
            "control_mean_cov",
            "treatment_mean_cov",
            "effect_cov",
            "effect_control_mean_cov",
        ):
            expected = sum(wi**2 * b[attr] for wi, b in zip(w, MEAN_STRATA))
            self.assertAlmostEqual(getattr(combined, attr), expected, places=DECIMALS)
        # The folded means stay the n_users-weighted averages.
        self.assertAlmostEqual(
            combined.control_mean,
            sum(wi * b["control_mean"] for wi, b in zip(w, MEAN_STRATA)),
            places=DECIMALS,
        )

    def test_mean_add_does_not_add_between_strata_spread(self):
        # The strata means differ (10 vs 20), so a law-of-total-covariance fold
        # would inject a large between term. Guard against that regression: the
        # combined control-mean variance must stay below the smallest single
        # stratum variance (shrinks with more data), never balloon past it.
        combined = reduce(
            operator.add,
            [_mean_stratum_stat(b, is_baseline=False) for b in MEAN_STRATA],
        )
        self.assertLess(
            combined.control_mean_cov,
            min(b["control_mean_cov"] for b in MEAN_STRATA),
        )

    def test_ratio_add_uses_squared_weight_covariance(self):
        strata = [
            SwitchbackRatioStatistic(
                n=int(b["n_users"]),
                n_users=int(b["n_users"]),
                n_periods=10.0,
                is_baseline=False,
                **RATIO_BLOCK,
            )
            for b in MEAN_STRATA
        ]
        combined = reduce(operator.add, strata)
        total = sum(b["n_users"] for b in MEAN_STRATA)
        w = [b["n_users"] / total for b in MEAN_STRATA]
        sq = sum(wi**2 for wi in w)
        # Every stratum shares RATIO_BLOCK, so each combined covariance entry is
        # (sum_k w_k^2) times the shared value.
        for attr in (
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
        ):
            self.assertAlmostEqual(
                getattr(combined, attr), sq * RATIO_BLOCK[attr], places=DECIMALS
            )

    def test_folded_se_matches_independent_combination(self):
        # End-to-end: the folded standard error equals the one implied by the
        # sum_k w_k^2 Sigma_k combination, not an inflated law-of-total-cov SE.
        folded = switchback_moments_result(
            [_mean_stratum_stat(b, is_baseline=False) for b in MEAN_STRATA],
            relative=False,
            post_stratify=False,
        )
        total = sum(b["n_users"] for b in MEAN_STRATA)
        w = [b["n_users"] / total for b in MEAN_STRATA]
        effect_cov = sum(wi**2 * b["effect_cov"] for wi, b in zip(w, MEAN_STRATA))
        factor = switchback_absolute_impact_factor(0.0, 0.0)
        self.assertAlmostEqual(
            folded.standard_error, np.sqrt(effect_cov) * factor, places=DECIMALS
        )


def _switchback_goal_mean_metric():
    return dataclasses.replace(_switchback_mean_metric(), business_metric_type=["goal"])


class TestSwitchbackMidExperimentPowerDisabled(TestCase):
    def test_decision_making_conditions_false_for_switchback(self):
        # A relative, dimensionless goal metric would otherwise enable
        # mid-experiment power; the switchback flag must turn it off.
        metric = _switchback_goal_mean_metric()
        switchback = _switchback_analysis()
        parallel = dataclasses.replace(switchback, is_switchback=False)
        self.assertTrue(decision_making_conditions(metric, parallel))
        self.assertFalse(decision_making_conditions(metric, switchback))

    def test_no_power_response_for_switchback_goal_metric(self):
        results = process_single_metric(
            rows=_mean_rows("dim_unit_region"),  # type: ignore
            metric=_switchback_goal_mean_metric(),
            analyses=[_switchback_analysis(post_stratification_enabled=True)],
        )
        analysis_result = results.analyses[0]
        self.assertIsNone(analysis_result.error)
        variation = analysis_result.dimensions[0].variations[1]
        assert isinstance(variation, FrequentistVariationResponse)
        self.assertIsNone(variation.power)


# Scaled-impact fixtures: a switchback observed over SCALED_N_PERIODS periods.
# The raw (unit, period) observation count per arm (SCALED_ARM_OBS = SQL `users`)
# grows with the number of periods, so it must NOT be used directly as the
# population. The scaled daily impact instead uses observations PER PERIOD,
# n / n_periods, summed across arms -- a per-observation count that is robust to
# observations-per-user varying. 50% traffic, half-day (12h) periods; the
# intrinsic half-time absolute-impact factor is 2.
SCALED_N_PERIODS = 12.0
SCALED_ARM_OBS = 12000  # per arm, summed over all periods -> 1000 per period
SCALED_OBS_PER_PERIOD = 2 * (SCALED_ARM_OBS / SCALED_N_PERIODS)  # both arms = 2000
SCALED_TRAFFIC = 0.5
SCALED_PERIOD_DAYS = 0.5


def _scaled_mean_stats(n_periods=SCALED_N_PERIODS):
    # n = (unit, period) observations per arm (grows with the number of
    # periods); n / n_periods is the per-period population the effect applies to.
    return mean_stats(n=SCALED_ARM_OBS, n_users=1000, n_periods=n_periods)


def _scaled_adjustment(period_length_days=SCALED_PERIOD_DAYS):
    # Daily rate = (observations per period) / (traffic * period length). Burn
    # trimming lives on the effect estimate, not here, so no active_fraction.
    return SCALED_OBS_PER_PERIOD / (SCALED_TRAFFIC * period_length_days)


def _scaled_freq_config(
    burn_in_prop=0.0,
    burn_out_prop=0.0,
    period_length_days=SCALED_PERIOD_DAYS,
    total_users=SCALED_ARM_OBS * 2,
):
    return FrequentistConfig(
        difference_type="scaled",
        total_users=total_users,
        traffic_percentage=SCALED_TRAFFIC,
        phase_length_days=30.0,
        switchback_period_length_days=period_length_days,
        switchback_burn_in_prop=burn_in_prop,
        switchback_burn_out_prop=burn_out_prop,
    )


def _scaled_bayes(stats, **kwargs):
    config = _scaled_freq_config(**kwargs)
    return EffectBayesianABTest(
        [stats],
        EffectBayesianConfig(
            difference_type="scaled",
            prior_effect=GaussianPrior(mean=0, variance=1, proper=False),
            inverse=False,
            total_users=config.total_users,
            traffic_percentage=config.traffic_percentage,
            phase_length_days=config.phase_length_days,
            switchback_period_length_days=config.switchback_period_length_days,
            switchback_burn_in_prop=config.switchback_burn_in_prop,
            switchback_burn_out_prop=config.switchback_burn_out_prop,
        ),
    )


class TestSwitchbackScaledImpact(TestCase):
    def test_scaled_mean_uses_raw_effect_and_daily_adjustment(self):
        res = TwoSidedTTest(
            [_scaled_mean_stats()], _scaled_freq_config()
        ).compute_result()
        self.assertIsNone(res.errorMessage)
        # Raw per-period effect (NOT the 2/active_fraction-scaled absolute
        # effect) turned into a per-day population total, scaled by the distinct
        # unit count rather than the (far larger) observation count.
        self.assertAlmostEqual(
            res.expected,
            MEAN_BLOCK["effect"] * _scaled_adjustment(),
            places=DECIMALS,
        )

    def test_unscored_periods_do_not_inflate_daily_impact(self):
        # Two scored periods with 100 observations per arm, then 100
        # control-only observations. `users` is 300 and 200. `scored_users`
        # is 200 on each arm. Dividing `users` by the 2 scored periods would
        # report 250 observations per period; the daily total uses 200.
        rows = []
        for variation, users in (("0", 300), ("1", 200)):
            rows.append(
                {
                    "variation": variation,
                    "users": users,
                    "scored_users": 200,
                    "n_clusters": 100,
                    "n_periods": 2.0,
                    "main_sum": 0.0,
                    **MEAN_BLOCK,
                }
            )
        analysis = dataclasses.replace(
            _switchback_analysis(),
            difference_type="scaled",
            traffic_percentage=SCALED_TRAFFIC,
            switchback_period_length_days=SCALED_PERIOD_DAYS,
        )
        results = process_single_metric(
            rows=rows,  # type: ignore
            metric=_switchback_mean_metric(),
            analyses=[analysis],
        )
        analysis_result = results.analyses[0]
        self.assertIsNone(analysis_result.error)
        baseline = analysis_result.dimensions[0].variations[0]
        variation = analysis_result.dimensions[0].variations[1]
        assert isinstance(variation, FrequentistVariationResponse)
        self.assertEqual(baseline.users, 300)
        per_period = 200.0
        adjustment = per_period / (SCALED_TRAFFIC * SCALED_PERIOD_DAYS)
        self.assertAlmostEqual(
            variation.expected,
            MEAN_BLOCK["effect"] * adjustment,
            places=DECIMALS,
        )

    def test_scaled_mean_omits_absolute_impact_factor(self):
        # The absolute test applies the intrinsic half-time factor (= 2); the
        # scaled impact must divide it back out, using the raw per-period effect.
        absolute = TwoSidedTTest(
            [mean_stats()], FrequentistConfig(difference_type="absolute")
        ).compute_result()
        scaled = TwoSidedTTest(
            [_scaled_mean_stats()], _scaled_freq_config()
        ).compute_result()
        factor = switchback_absolute_impact_factor(0.0, 0.0)
        self.assertAlmostEqual(
            scaled.expected / _scaled_adjustment(),
            absolute.expected / factor,
            places=DECIMALS,
        )

    def test_scaled_mean_ci_scales_like_the_point(self):
        res = TwoSidedTTest(
            [_scaled_mean_stats()], _scaled_freq_config()
        ).compute_result()
        factor = switchback_absolute_impact_factor(0.0, 0.0)
        # Same stats (same distinct-unit count) so the t-interval degrees of
        # freedom match and the only difference is the scaled vs absolute scale.
        base = TwoSidedTTest(
            [_scaled_mean_stats()], FrequentistConfig(difference_type="absolute")
        ).compute_result()
        adjustment = _scaled_adjustment()
        res_lower, res_upper = res.ci
        base_lower, base_upper = base.ci
        assert res_lower is not None and res_upper is not None
        assert base_lower is not None and base_upper is not None
        # base CI carries the factor-2 absolute effect; divide it out and
        # re-scale by the daily adjustment to recover the scaled CI.
        self.assertAlmostEqual(
            res_lower, base_lower / factor * adjustment, places=DECIMALS
        )
        self.assertAlmostEqual(
            res_upper, base_upper / factor * adjustment, places=DECIMALS
        )

    def test_scaled_mean_burn_correction_lives_on_effect_estimate(self):
        no_burn = TwoSidedTTest([_scaled_mean_stats()], _scaled_freq_config())
        burned = TwoSidedTTest(
            [_scaled_mean_stats()],
            _scaled_freq_config(burn_in_prop=0.1, burn_out_prop=0.1),
        )
        # The burn correction (1 / active_fraction) is applied to the effect
        # estimate, not the per-day adjustment. The scaled moments point is the
        # burn-corrected per-period effect (no x2 half-time factor): raw with no
        # trimming, raw / active_fraction with trimming.
        self.assertAlmostEqual(
            no_burn.moments_result.point_estimate,
            MEAN_BLOCK["effect"],
            places=DECIMALS,
        )
        self.assertAlmostEqual(
            burned.moments_result.point_estimate,
            MEAN_BLOCK["effect"] / 0.8,
            places=DECIMALS,
        )
        # The per-day adjustment no longer depends on the burn props.
        no_burn_adjustment = no_burn.scaled_impact_adjustment
        burned_adjustment = burned.scaled_impact_adjustment
        assert no_burn_adjustment is not None and burned_adjustment is not None
        self.assertAlmostEqual(
            no_burn_adjustment,
            burned_adjustment,
            places=DECIMALS,
        )
        # End-to-end the scaled impact is the burn-corrected per-period effect
        # times the (burn-independent) daily adjustment; trimming inflates it by
        # 1 / active_fraction.
        self.assertAlmostEqual(
            burned.compute_result().expected,
            (MEAN_BLOCK["effect"] / 0.8) * _scaled_adjustment(),
            places=DECIMALS,
        )
        self.assertAlmostEqual(
            burned.compute_result().expected / no_burn.compute_result().expected,
            1.0 / 0.8,
            places=DECIMALS,
        )

    def test_scaled_ratio_is_not_eligible(self):
        res = TwoSidedTTest([ratio_stats()], _scaled_freq_config()).compute_result()
        error_message = res.errorMessage
        assert error_message is not None
        self.assertIn("switchback mean", error_message)
        self.assertEqual(res.expected, 0)

    def test_scaled_mean_cluster_subunit_metric_uses_observations_per_period(self):
        # A cluster switchback flags its mean metrics as scalable cluster
        # sub-unit metrics (scale_by_sub_unit_count=True), but the switchback
        # query emits no sub_count, so total_sub_units is 0. Scaled impact must
        # still use observations per period (n / n_periods), never total_users /
        # the raw observation count, rather than erroring with "no units".
        test = TwoSidedTTest([_scaled_mean_stats()], _scaled_freq_config())
        test.scale_by_sub_unit_count = True
        test.total_sub_units = 0
        res = test.compute_result()
        self.assertIsNone(res.errorMessage)
        self.assertAlmostEqual(
            res.expected,
            MEAN_BLOCK["effect"] * _scaled_adjustment(),
            places=DECIMALS,
        )

    def test_scaled_mean_missing_period_length_errors(self):
        res = TwoSidedTTest(
            [_scaled_mean_stats()], _scaled_freq_config(period_length_days=0.0)
        ).compute_result()
        self.assertEqual(res.errorMessage, NO_UNITS_IN_VARIATION_MESSAGE)

    def test_scaled_mean_ignores_total_users_observation_count(self):
        # `total_users` counts (unit, period) observations, which grow with the
        # number of switchback periods; the scaled daily impact must depend only
        # on observations per period (n / n_periods), not on total_users.
        # Changing total_users by an order of magnitude must not move the result
        # (the old code scaled by it and would fail this).
        small = TwoSidedTTest(
            [_scaled_mean_stats()],
            _scaled_freq_config(total_users=1000),
        ).compute_result()
        large = TwoSidedTTest(
            [_scaled_mean_stats()],
            _scaled_freq_config(total_users=SCALED_ARM_OBS * 20),
        ).compute_result()
        self.assertAlmostEqual(small.expected, large.expected, places=DECIMALS)
        self.assertAlmostEqual(
            small.expected,
            MEAN_BLOCK["effect"] * _scaled_adjustment(),
            places=DECIMALS,
        )

    def test_scaled_daily_impact_is_invariant_to_period_count(self):
        # The core fix: a T-period experiment and the same balanced experiment
        # run for a single period (same per-period population) must report the
        # same daily impact. Here both have 1000 observations per period per
        # arm; the long run just accumulates T times as many observations.
        one_period = TwoSidedTTest(
            [mean_stats(n=1000, n_periods=1.0)], _scaled_freq_config()
        ).compute_result()
        ten_periods = TwoSidedTTest(
            [mean_stats(n=10000, n_periods=10.0)], _scaled_freq_config()
        ).compute_result()
        self.assertIsNone(one_period.errorMessage)
        self.assertIsNone(ten_periods.errorMessage)
        self.assertAlmostEqual(
            one_period.expected, ten_periods.expected, places=DECIMALS
        )
        # And it equals the raw effect times (obs per period / traffic / period
        # length): 1000 obs/period/arm x 2 arms = 2000, / 0.5 / 0.5.
        expected_adjustment = 2000.0 / (SCALED_TRAFFIC * SCALED_PERIOD_DAYS)
        self.assertAlmostEqual(
            one_period.expected,
            MEAN_BLOCK["effect"] * expected_adjustment,
            places=DECIMALS,
        )
        # Conversely, holding the observation count fixed but spreading it over
        # MORE periods lowers the per-period population and so the daily impact.
        # The old formulas (scale by total_users or by distinct n_users, both
        # n_periods-independent) would report the SAME value here and fail.
        fewer_periods = TwoSidedTTest(
            [mean_stats(n=10000, n_periods=5.0)], _scaled_freq_config()
        ).compute_result()
        more_periods = TwoSidedTTest(
            [mean_stats(n=10000, n_periods=20.0)], _scaled_freq_config()
        ).compute_result()
        self.assertAlmostEqual(
            fewer_periods.expected / more_periods.expected, 4.0, places=DECIMALS
        )

    def test_bayesian_scaled_mean_matches_frequentist_point(self):
        freq = TwoSidedTTest(
            [_scaled_mean_stats()], _scaled_freq_config()
        ).compute_result()
        bayes = _scaled_bayes(_scaled_mean_stats()).compute_result()
        self.assertIsNone(bayes.errorMessage)
        self.assertAlmostEqual(
            bayes.expected,
            MEAN_BLOCK["effect"] * _scaled_adjustment(),
            places=DECIMALS,
        )
        self.assertAlmostEqual(bayes.expected, freq.expected, places=DECIMALS)


class TestSwitchbackReversedStatistic(TestCase):
    """Unit tests for the orientation-reversal used when the analysis baseline
    is the SQL treatment arm (baseline_index != 0)."""

    def test_mean_reversed_swaps_means_and_negates_effect(self):
        stat = SwitchbackMeanStatistic(
            n=100, n_users=80, n_periods=10.0, is_baseline=False, **MEAN_BLOCK
        )
        rev = stat.reversed()
        # control/treatment swap, effect negates.
        self.assertAlmostEqual(rev.control_mean, MEAN_BLOCK["treatment_mean"])
        self.assertAlmostEqual(rev.treatment_mean, MEAN_BLOCK["control_mean"])
        self.assertAlmostEqual(rev.effect, -MEAN_BLOCK["effect"])
        # effect_cov (variance of -effect) is unchanged.
        self.assertAlmostEqual(rev.effect_cov, MEAN_BLOCK["effect_cov"])
        # New control_mean_cov = Var(control + effect) = caa + 2cab + cbb.
        self.assertAlmostEqual(
            rev.control_mean_cov,
            MEAN_BLOCK["control_mean_cov"]
            + 2 * MEAN_BLOCK["effect_control_mean_cov"]
            + MEAN_BLOCK["effect_cov"],
        )
        # New effect_control_mean_cov = Cov(-effect, control + effect).
        self.assertAlmostEqual(
            rev.effect_control_mean_cov,
            -(MEAN_BLOCK["effect_control_mean_cov"] + MEAN_BLOCK["effect_cov"]),
        )

    def test_mean_reversed_twice_is_identity(self):
        # Use a SQL-consistent block: treatment_mean_cov = Var(control + effect)
        # = caa + 2cab + cbb, which the reversal relies on being the measured
        # treatment variance. (The shared MEAN_BLOCK fixture uses an arbitrary
        # display value for treatment_mean_cov that does not satisfy this
        # algebraic identity.)
        block: _MeanBlock = {
            **MEAN_BLOCK,
            "treatment_mean_cov": (
                MEAN_BLOCK["control_mean_cov"]
                + 2 * MEAN_BLOCK["effect_control_mean_cov"]
                + MEAN_BLOCK["effect_cov"]
            ),
        }
        stat = SwitchbackMeanStatistic(
            n=100, n_users=80, n_periods=10.0, is_baseline=False, **block
        )
        rr = stat.reversed().reversed()
        for attr in block:
            self.assertAlmostEqual(
                getattr(rr, attr), getattr(stat, attr), places=DECIMALS
            )

    def test_ratio_reversed_twice_is_identity(self):
        # The ratio estimator stores the full 4x4, so the contrast-basis fields
        # round-trip exactly; only the derived component treatment means are
        # re-derived from the (control, effect) basis on each reversal.
        stat = SwitchbackRatioStatistic(
            n=100, n_users=80, n_periods=10.0, is_baseline=False, **RATIO_BLOCK
        )
        rr = stat.reversed().reversed()
        contrast_fields = [k for k in RATIO_BLOCK if not k.endswith("_treatment_mean")]
        for attr in contrast_fields:
            self.assertAlmostEqual(
                getattr(rr, attr), getattr(stat, attr), places=DECIMALS
            )
        # treatment means are control + effect, so they round-trip too.
        self.assertAlmostEqual(
            rr.numerator_treatment_mean, RATIO_BLOCK["numerator_treatment_mean"]
        )
        self.assertAlmostEqual(
            rr.denominator_treatment_mean, RATIO_BLOCK["denominator_treatment_mean"]
        )

    def test_ratio_reversed_swaps_component_means_and_negates_effects(self):
        stat = SwitchbackRatioStatistic(
            n=100, n_users=80, n_periods=10.0, is_baseline=False, **RATIO_BLOCK
        )
        rev = stat.reversed()
        self.assertAlmostEqual(
            rev.numerator_control_mean, RATIO_BLOCK["numerator_treatment_mean"]
        )
        self.assertAlmostEqual(rev.numerator_effect, -RATIO_BLOCK["numerator_effect"])
        self.assertAlmostEqual(
            rev.denominator_control_mean, RATIO_BLOCK["denominator_treatment_mean"]
        )
        self.assertAlmostEqual(
            rev.denominator_effect, -RATIO_BLOCK["denominator_effect"]
        )


def _reverse_freq_config(difference_type):
    return FrequentistConfig(difference_type=difference_type, switchback_reverse=True)


class TestSwitchbackBaselineReversal(TestCase):
    """End-to-end: picking the second variation as the analysis baseline must
    flip the sign of the effect and denominate relative lift by the chosen
    baseline's mean, for both mean and ratio switchback metrics."""

    def test_mean_absolute_effect_negates(self):
        base = TwoSidedTTest(
            [mean_stats()], FrequentistConfig(difference_type="absolute")
        ).moments_result
        rev = TwoSidedTTest(
            [mean_stats()], _reverse_freq_config("absolute")
        ).moments_result
        self.assertAlmostEqual(
            rev.point_estimate, -base.point_estimate, places=DECIMALS
        )
        # The standard error of the (negated) effect is unchanged.
        self.assertAlmostEqual(rev.standard_error, base.standard_error, places=DECIMALS)

    def test_mean_relative_lift_uses_chosen_baseline_mean(self):
        rev = TwoSidedTTest(
            [mean_stats()], _reverse_freq_config("relative")
        ).moments_result
        # Reversed lift = (control - treatment) / treatment_mean.
        cm, tm, eff = (
            MEAN_BLOCK["control_mean"],
            MEAN_BLOCK["treatment_mean"],
            MEAN_BLOCK["effect"],
        )
        self.assertAlmostEqual(rev.point_estimate, (-eff) / abs(tm), places=DECIMALS)
        # Sanity: differs from the var0-denominated lift.
        self.assertNotAlmostEqual(rev.point_estimate, (-eff) / abs(cm), places=DECIMALS)

    def test_mean_reversed_display_means_swap(self):
        ctrl, trt = mean_stats()
        rev = TwoSidedTTest([(ctrl, trt)], _reverse_freq_config("absolute"))
        # stat_a is the (new) baseline arm, stat_b the (new) variation arm.
        self.assertAlmostEqual(
            rev.stat_a.unadjusted_mean, MEAN_BLOCK["treatment_mean"], places=DECIMALS
        )
        self.assertAlmostEqual(
            rev.stat_b.unadjusted_mean, MEAN_BLOCK["control_mean"], places=DECIMALS
        )

    def test_ratio_absolute_effect_negates(self):
        base = TwoSidedTTest(
            [ratio_stats()], FrequentistConfig(difference_type="absolute")
        ).moments_result
        rev = TwoSidedTTest(
            [ratio_stats()], _reverse_freq_config("absolute")
        ).moments_result
        self.assertAlmostEqual(
            rev.point_estimate, -base.point_estimate, places=DECIMALS
        )
        self.assertAlmostEqual(rev.standard_error, base.standard_error, places=DECIMALS)


if __name__ == "__main__":
    unittest_main()
