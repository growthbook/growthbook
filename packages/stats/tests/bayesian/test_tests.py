from dataclasses import asdict
from functools import partial
from unittest import TestCase, main as unittest_main

import numpy as np
from scipy.integrate import quad
from scipy.stats import norm

from gbstats.bayesian.tests import (
    BayesianTestResult,
    GaussianPrior,
    EffectBayesianABTest,
    GaussianPrior,
    EffectBayesianConfig,
)
from gbstats.frequentist.tests import FrequentistConfig, TwoSidedTTest

from gbstats.models.statistics import (
    ProportionStatistic,
    RatioStatistic,
    SampleMeanStatistic,
    QuantileStatistic,
)
from gbstats.models.results import Uplift

DECIMALS = 5
round_ = partial(np.round, decimals=DECIMALS)


def round_results_dict(result_dict):
    for k, v in result_dict.items():
        if k in ["errorMessage", "riskType"]:
            pass
        elif k == "uplift":
            v = {
                kk: round_(vv) if isinstance(vv, float) else vv for kk, vv in v.items()
            }
        elif k == "effectMoments":
            # Expected results here set it to None; see TestEffectMoments
            v = None
        elif k == "ci":
            v = (round_(v[0]), round_(v[1]))
        else:
            v = [round_(x) for x in v] if isinstance(v, list) else round_(v)
        result_dict[k] = v
    return result_dict


class TestBinom(TestCase):
    def test_bayesian_binomial_ab_test(self):
        stat_a = ProportionStatistic(sum=49, n=100)
        stat_b = ProportionStatistic(sum=51, n=100)
        result = EffectBayesianABTest([(stat_a, stat_b)]).compute_result()
        expected_rounded_dict = asdict(
            BayesianTestResult(
                expected=0.04082,
                ci=(-0.24779, 0.32943),
                uplift=Uplift(dist="normal", mean=0.04082, stddev=0.14725),
                chanceToWin=0.60918,
                risk=[0.0814, 0.04058],
                riskType="relative",
                errorMessage=None,
                effectMoments=None,
            )
        )
        result_rounded_dict = round_results_dict(asdict(result))
        self.assertDictEqual(result_rounded_dict, expected_rounded_dict)

    def test_missing_data(self):
        result = EffectBayesianABTest(
            [(ProportionStatistic(0, 0), ProportionStatistic(0, 0))]
        ).compute_result()
        self.assertEqual(result.chanceToWin, 0.5)
        self.assertEqual(result.expected, 0)


class TestNorm(TestCase):
    def setUp(self):
        self.stat_a = SampleMeanStatistic(sum=100, sum_squares=1002.25, n=10)
        self.stat_b = SampleMeanStatistic(sum=105, sum_squares=1111.5, n=10)

    def test_bayesian_gaussian_ab_test(self):
        result = EffectBayesianABTest([(self.stat_a, self.stat_b)]).compute_result()
        expected_rounded_dict = asdict(
            BayesianTestResult(
                expected=0.05,
                ci=(-0.02, 0.12),
                uplift=Uplift(dist="normal", mean=0.05, stddev=0.03572),
                chanceToWin=0.91923,
                risk=[0.05131, 0.00131],
                riskType="relative",
                errorMessage=None,
                effectMoments=None,
            )
        )

        result_rounded_dict = round_results_dict(asdict(result))
        self.assertDictEqual(result_rounded_dict, expected_rounded_dict)

    def test_bayesian_gaussian_ab_test_informative(self):
        result = EffectBayesianABTest(
            [(self.stat_a, self.stat_b)],
            EffectBayesianConfig(
                prior_effect=GaussianPrior(mean=0.1, variance=0.1, proper=True)
            ),
        ).compute_result()
        expected_rounded_dict = asdict(
            BayesianTestResult(
                expected=0.05063,
                ci=(-0.01893, 0.12019),
                uplift=Uplift(dist="normal", mean=0.05063, stddev=0.03549),
                chanceToWin=0.92315,
                risk=[0.05186, 0.00123],
                riskType="relative",
                errorMessage=None,
                effectMoments=None,
            )
        )

        result_rounded_dict = round_results_dict(asdict(result))
        self.assertDictEqual(result_rounded_dict, expected_rounded_dict)

    def test_missing_data(self):
        result = EffectBayesianABTest(
            [(SampleMeanStatistic(0, 0, 0), SampleMeanStatistic(0, 0, 0))]
        ).compute_result()
        self.assertEqual(result.chanceToWin, 0.5)
        self.assertEqual(result.expected, 0)


class TestEffectBayesianABTest(TestCase):
    def test_bayesian_effect_ab_test(self):
        nu = 0.9
        n_c = 11054
        n_t = 10861
        quantile_hat_c = 7.157987489967789
        quantile_hat_t = 7.694499927525767
        quantile_lower_c = 7.098780136176828
        quantile_lower_t = 7.64180598628119
        quantile_upper_c = 7.217194843758751
        quantile_upper_t = 7.747193868770344

        gaussian_improper_flat_prior = GaussianPrior(proper=False)
        gaussian_flat_prior = GaussianPrior(variance=float(1e6), proper=True)
        gaussian_inf_prior = GaussianPrior(variance=float(1), proper=True)
        effect_config_improper_flat = EffectBayesianConfig(
            difference_type="absolute", prior_effect=gaussian_improper_flat_prior
        )
        effect_config_flat = EffectBayesianConfig(
            difference_type="absolute", prior_effect=gaussian_flat_prior
        )
        effect_config_inf = EffectBayesianConfig(
            difference_type="absolute", prior_effect=gaussian_inf_prior
        )
        effect_config_flat_rel = EffectBayesianConfig(
            difference_type="relative", prior_effect=gaussian_flat_prior
        )
        effect_config_inf_rel = EffectBayesianConfig(
            difference_type="relative", prior_effect=gaussian_inf_prior
        )

        q_stat_c = QuantileStatistic(
            n=n_c,
            n_star=n_c,
            nu=nu,
            quantile_hat=quantile_hat_c,
            quantile_lower=quantile_lower_c,
            quantile_upper=quantile_upper_c,
        )
        q_stat_t = QuantileStatistic(
            n=n_t,
            n_star=n_t,
            nu=nu,
            quantile_hat=quantile_hat_t,
            quantile_lower=quantile_lower_t,
            quantile_upper=quantile_upper_t,
        )

        b_improper_flat = EffectBayesianABTest(
            [(q_stat_c, q_stat_t)], config=effect_config_improper_flat
        ).compute_result()
        b_flat = EffectBayesianABTest(
            [(q_stat_c, q_stat_t)], config=effect_config_flat
        ).compute_result()
        b_relative_flat = EffectBayesianABTest(
            [(q_stat_c, q_stat_t)], config=effect_config_flat_rel
        ).compute_result()
        b_informative = EffectBayesianABTest(
            [(q_stat_c, q_stat_t)], config=effect_config_inf
        ).compute_result()
        b_relative_informative = EffectBayesianABTest(
            [(q_stat_c, q_stat_t)], config=effect_config_inf_rel
        ).compute_result()

        self.assertEqual(b_improper_flat.expected, 0.5365124375579775)
        self.assertEqual(b_flat.expected, 0.536512437540855)
        self.assertEqual(b_relative_flat.expected, 0.07495297222736319)
        self.assertEqual(b_informative.expected, 0.536495315442269)
        self.assertEqual(b_relative_informative.expected, 0.07495037261804469)
        self.assertEqual(b_improper_flat.ci, (0.4572559589115422, 0.6157689162044128))
        self.assertEqual(b_flat.ci, (0.4572559588956844, 0.6157689161860256))
        self.assertEqual(b_relative_flat.ci, (0.06341005842481906, 0.08649588602990732))
        self.assertEqual(b_informative.ci, (0.4572401014910488, 0.6157505293934892))
        self.assertEqual(
            b_relative_informative.ci, (0.06340765898986044, 0.08649308624622894)
        )

        # adding another test for risk
        s = 1
        quantile_lower_c = quantile_hat_c - s
        quantile_lower_t = quantile_hat_t - s
        quantile_upper_c = quantile_hat_c + s
        quantile_upper_t = quantile_hat_t + s
        q_stat_c = QuantileStatistic(
            n=n_c,
            n_star=n_c,
            nu=nu,
            quantile_hat=quantile_hat_c,
            quantile_lower=quantile_lower_c,
            quantile_upper=quantile_upper_c,
        )
        q_stat_t = QuantileStatistic(
            n=n_t,
            n_star=n_t,
            nu=nu,
            quantile_hat=quantile_hat_t,
            quantile_lower=quantile_lower_t,
            quantile_upper=quantile_upper_t,
        )

        b_flat = EffectBayesianABTest(
            [(q_stat_c, q_stat_t)], config=effect_config_flat
        ).compute_result()
        m, s = b_flat.expected, (
            (b_flat.ci[1] - b_flat.ci[0]) / (2 * norm.ppf(0.975))
            if b_flat.ci[0] is not None and b_flat.ci[1] is not None
            else 0
        )

        np.random.seed(20240329)
        y = s * np.random.normal(size=int(1e7)) + m
        risk_empirical_trt = -np.mean(y[y < 0]) * np.mean(y < 0)
        risk_empirical_ctrl = np.mean(y[y > 0]) * np.mean(y > 0)
        np.testing.assert_almost_equal(b_flat.risk[0], risk_empirical_ctrl, decimal=3)
        np.testing.assert_almost_equal(b_flat.risk[1], risk_empirical_trt, decimal=3)


class TestGaussianEffectRelativeAbsolutePriors(TestCase):
    def test_bayesian_effect_relative_effect(self):
        stat_c = SampleMeanStatistic(n=100, sum=1000, sum_squares=200000)
        stat_t = SampleMeanStatistic(n=100, sum=1100, sum_squares=200005)

        gaussian_inf_prior = GaussianPrior(mean=1, variance=1, proper=True)
        abs_config_inf = EffectBayesianConfig(
            difference_type="absolute", prior_effect=gaussian_inf_prior
        )
        rel_config_inf = EffectBayesianConfig(
            difference_type="relative", prior_effect=gaussian_inf_prior
        )

        abs_test = EffectBayesianABTest([(stat_c, stat_t)], abs_config_inf)
        rel_test = EffectBayesianABTest([(stat_c, stat_t)], rel_config_inf)
        abs_res = abs_test.compute_result()
        rel_res = rel_test.compute_result()

        # rescaling keeps CTW pretty close
        self.assertAlmostEqual(abs_res.chanceToWin, rel_res.chanceToWin, places=2)


class TestGetRiskNumericalStability(TestCase):
    def test_extreme_mu_over_sigma_no_overflow(self):
        # Posterior with tiny sigma (e.g. quantile metric over discrete values at
        # large n). Previously overflowed inside scipy truncnorm.
        risk = EffectBayesianABTest.get_risk(mu=0.01, sigma=4.5e-9)
        self.assertEqual(risk, [0.01, 0.0])
        risk_neg = EffectBayesianABTest.get_risk(mu=-0.01, sigma=4.5e-9)
        self.assertEqual(risk_neg, [0.0, 0.01])

    def test_normal_inputs_bit_exact_regression(self):
        # Short-circuit must not change results in the normal regime.
        mu, sigma = 0.1, 0.05
        # hardcoded expected values from previous implementation
        # to ensure that the new implementation is correct
        expected = [round(x, 10) for x in [0.1004245351308, 0.0004245351308414]]
        self.assertEqual(
            [round(x, 10) for x in EffectBayesianABTest.get_risk(mu, sigma)], expected
        )


class TestScaledImpactSubUnitCluster(TestCase):
    """Bayesian scaled impact for sub-unit cluster ratio metrics uses the
    sub-unit count rather than the cluster count."""

    def setUp(self):
        # baseline mean = 200/500 = 0.4, variation mean = 260/520 = 0.5
        self.stat_a = RatioStatistic(
            n=100,
            m_statistic=SampleMeanStatistic(n=100, sum=200, sum_squares=600),
            d_statistic=SampleMeanStatistic(n=100, sum=500, sum_squares=3000),
            m_d_sum_of_products=1200,
        )
        self.stat_b = RatioStatistic(
            n=100,
            m_statistic=SampleMeanStatistic(n=100, sum=260, sum_squares=900),
            d_statistic=SampleMeanStatistic(n=100, sum=520, sum_squares=3200),
            m_d_sum_of_products=1500,
        )
        self.total_users = 200  # clusters
        self.total_sub_units = 1020  # sub-units (500 + 520)

    def _result(self, difference_type, scale_by_sub_unit_count=True):
        config = EffectBayesianConfig(
            difference_type=difference_type,
            total_users=self.total_users,
            traffic_percentage=1.0,
            phase_length_days=1.0,
        )
        test = EffectBayesianABTest([(self.stat_a, self.stat_b)], config)
        test.total_sub_units = self.total_sub_units
        test.scale_by_sub_unit_count = scale_by_sub_unit_count
        return test.compute_result()

    def test_scales_by_sub_unit_count(self):
        absolute = self._result("absolute")
        scaled = self._result("scaled")
        self.assertIsNone(scaled.errorMessage)
        self.assertAlmostEqual(absolute.expected, 0.1)
        self.assertAlmostEqual(
            scaled.expected, absolute.expected * self.total_sub_units
        )
        self.assertNotAlmostEqual(scaled.expected, absolute.expected * self.total_users)

    def test_errors_when_flag_not_set(self):
        scaled = self._result("scaled", scale_by_sub_unit_count=False)
        self.assertIsNotNone(scaled.errorMessage)


class TestEffectMoments(TestCase):
    def setUp(self):
        self.stat_a = SampleMeanStatistic(sum=100, sum_squares=1002.25, n=10)
        self.stat_b = SampleMeanStatistic(sum=105, sum_squares=1111.5, n=10)
        self.prior = GaussianPrior(mean=0.1, variance=0.1, proper=True)

    def _results(self, difference_type):
        bayesian = EffectBayesianABTest(
            [(self.stat_a, self.stat_b)],
            EffectBayesianConfig(
                difference_type=difference_type,
                total_users=20,
                prior_effect=self.prior,
            ),
        ).compute_result()
        frequentist = TwoSidedTTest(
            [(self.stat_a, self.stat_b)],
            FrequentistConfig(difference_type=difference_type, total_users=20),
        ).compute_result()
        return bayesian, frequentist

    def test_proper_prior_does_not_change_moments(self):
        for difference_type in ["relative", "absolute", "scaled"]:
            result, frequentist = self._results(difference_type)
            self.assertIsNone(result.errorMessage)
            assert result.effectMoments is not None
            self.assertEqual(result.effectMoments, frequentist.effectMoments)
            self.assertNotEqual(result.effectMoments.pointEstimate, result.uplift.mean)
            self.assertNotEqual(
                result.effectMoments.standardError, result.uplift.stddev
            )

    def test_absent_from_default_output(self):
        result = EffectBayesianABTest(
            [(ProportionStatistic(0, 0), ProportionStatistic(0, 0))]
        ).compute_result()
        self.assertIsNotNone(result.errorMessage)
        self.assertIsNone(result.effectMoments)


class TestEffectBayesianReferenceValues(TestCase):
    """Posterior summaries checked against closed forms and numerical
    integration over the raw data, not against stored outputs."""

    def setUp(self):
        rng = np.random.default_rng(20261214)
        a = rng.normal(10, 2, 400)
        b = rng.normal(10.3, 3, 250)
        self.stats = [
            (
                SampleMeanStatistic(
                    n=len(a), sum=float(a.sum()), sum_squares=float((a**2).sum())
                ),
                SampleMeanStatistic(
                    n=len(b), sum=float(b.sum()), sum_squares=float((b**2).sum())
                ),
            )
        ]
        self.data_mean = b.mean() - a.mean()
        self.data_sd = np.sqrt(a.var(ddof=1) / len(a) + b.var(ddof=1) / len(b))

    def test_flat_prior(self):
        result = EffectBayesianABTest(
            self.stats, EffectBayesianConfig(difference_type="absolute")
        ).compute_result()
        m, s = self.data_mean, self.data_sd
        self.assertAlmostEqual(result.expected, m, 10)
        self.assertAlmostEqual(result.uplift.stddev, s, 10)
        self.assertAlmostEqual(result.chanceToWin, norm.sf(0, m, s), 10)
        self.assertAlmostEqual(result.ci[0], norm.ppf(0.025, m, s), 10)
        self.assertAlmostEqual(result.ci[1], norm.ppf(0.975, m, s), 10)
        # risk is E[max(X, 0)] and E[max(-X, 0)] for X ~ N(m, s^2)
        risk_ctrl = m * norm.cdf(m / s) + s * norm.pdf(m / s)
        risk_trt = -m * norm.cdf(-m / s) + s * norm.pdf(m / s)
        self.assertAlmostEqual(result.risk[0], risk_ctrl, 8)
        self.assertAlmostEqual(result.risk[1], risk_trt, 8)

    def test_inverse_metric_flips_chance_to_win_and_risk(self):
        regular = EffectBayesianABTest(
            self.stats, EffectBayesianConfig(difference_type="absolute")
        ).compute_result()
        inverse = EffectBayesianABTest(
            self.stats,
            EffectBayesianConfig(difference_type="absolute", inverse=True),
        ).compute_result()
        self.assertAlmostEqual(inverse.chanceToWin, 1 - regular.chanceToWin, 10)
        self.assertAlmostEqual(inverse.risk[0], regular.risk[1], 10)
        self.assertAlmostEqual(inverse.risk[1], regular.risk[0], 10)

    def test_proper_prior_matches_numerical_posterior(self):
        prior = GaussianPrior(mean=-0.1, variance=0.02, proper=True)
        result = EffectBayesianABTest(
            self.stats,
            EffectBayesianConfig(
                difference_type="absolute", prior_type="absolute", prior_effect=prior
            ),
        ).compute_result()

        def density(x):
            return norm.pdf(self.data_mean, x, self.data_sd) * norm.pdf(
                x, prior.mean, np.sqrt(prior.variance)
            )

        lo, hi = -3.0, 3.0
        total = quad(density, lo, hi, points=[0.0], epsabs=0)[0]
        post_mean = quad(lambda x: x * density(x), lo, hi, epsabs=0)[0] / total
        post_var = (
            quad(lambda x: (x - post_mean) ** 2 * density(x), lo, hi, epsabs=0)[0]
            / total
        )
        above_zero = quad(density, 0.0, hi, epsabs=0)[0] / total

        self.assertAlmostEqual(result.expected, post_mean, 7)
        self.assertAlmostEqual(result.uplift.stddev, np.sqrt(post_var), 7)
        self.assertAlmostEqual(result.chanceToWin, above_zero, 7)


if __name__ == "__main__":
    unittest_main()
