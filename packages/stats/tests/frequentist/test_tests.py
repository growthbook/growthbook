from dataclasses import asdict
from functools import partial
from typing import Optional
from unittest import TestCase, main as unittest_main

import numpy as np
from scipy.stats import norm, ttest_ind

from gbstats.messages import ZERO_NEGATIVE_VARIANCE_MESSAGE

from gbstats.frequentist.tests import (
    FrequentistConfig,
    FrequentistTestResult,
    SequentialConfig,
    SequentialTwoSidedTTest,
    TwoSidedTTest,
    OneSidedTreatmentGreaterTTest,
    OneSidedTreatmentLesserTTest,
    SequentialOneSidedTreatmentGreaterTTest,
    SequentialOneSidedTreatmentLesserTTest,
    sequential_interval_halfwidth,
)
from gbstats.models.statistics import (
    ProportionStatistic,
    RatioStatistic,
    RegressionAdjustedStatistic,
    SampleMeanStatistic,
    RegressionAdjustedRatioStatistic,
)
from gbstats.models.results import Uplift

DECIMALS = 5


def round_if_not_none(x: Optional[float], decimals: int):
    return np.round(x, decimals) if x is not None else None


round_ = partial(round_if_not_none, decimals=DECIMALS)


def _round_result_dict(result_dict):
    for k, v in result_dict.items():
        if k == "errorMessage" or isinstance(v, bool):
            pass
        elif k == "uplift":
            v = {
                kk: round_(vv) if isinstance(vv, float) else vv for kk, vv in v.items()
            }
        elif k == "effectMoments":
            # Expected results here set it to None; see TestEffectMoments
            v = None
        elif isinstance(v, tuple) and len(v) == 2:
            v_low = round_(v[0]) if v[0] is not None else None
            v_high = round_(v[1]) if v[1] is not None else None
            v = (v_low, v_high)
        elif isinstance(v, float):
            v = round_(v)
        result_dict[k] = v
    return result_dict


class TestTwoSidedTTest(TestCase):
    def setUp(self):
        self.stat_a = SampleMeanStatistic(sum=1396.87, sum_squares=52377.9767, n=3407)
        self.stat_b = SampleMeanStatistic(sum=2422.7, sum_squares=134698.29, n=3461)
        self.frequentist_config_rel = FrequentistConfig(difference_type="relative")
        self.frequentist_config_abs = FrequentistConfig(difference_type="absolute")

    def test_two_sided_ttest(self):
        result_dict = asdict(
            TwoSidedTTest(
                [(self.stat_a, self.stat_b)], self.frequentist_config_rel
            ).compute_result()
        )
        expected_rounded_dict = asdict(
            FrequentistTestResult(
                expected=0.70732,
                ci=(-0.03526, 1.44989),
                uplift=Uplift("normal", 0.70732, 0.37879),
                pValue=0.06191,
                pValueErrorMessage=None,
                errorMessage=None,
                effectMoments=None,
            )
        )
        if result_dict["pValue"]:
            self.assertDictEqual(_round_result_dict(result_dict), expected_rounded_dict)
        else:
            raise ValueError("pValue is None for TwoSidedTTest")

    def test_two_sided_ttest_absolute(self):
        result_dict = asdict(
            TwoSidedTTest(
                [(self.stat_a, self.stat_b)], self.frequentist_config_abs
            ).compute_result()
        )
        expected_rounded_dict = asdict(
            FrequentistTestResult(
                expected=0.7 - 0.41,
                ci=(0.04538, 0.53462),
                uplift=Uplift("normal", 0.29, 0.12478),
                pValue=0.02016,
                pValueErrorMessage=None,
                errorMessage=None,
                effectMoments=None,
            )
        )
        self.assertDictEqual(_round_result_dict(result_dict), expected_rounded_dict)

    def test_two_sided_ttest_binom(self):
        stat_a = ProportionStatistic(sum=14, n=28)
        stat_b = ProportionStatistic(sum=16, n=30)
        result_dict = asdict(
            TwoSidedTTest(
                [(stat_a, stat_b)], self.frequentist_config_rel
            ).compute_result()
        )
        expected_rounded_dict = asdict(
            FrequentistTestResult(
                expected=np.round((16 / 30 - 0.5) / 0.5, DECIMALS),
                ci=(-0.47767, 0.61101),
                uplift=Uplift("normal", 0.06667, 0.2717),
                pValue=0.80707,
                pValueErrorMessage=None,
                errorMessage=None,
                effectMoments=None,
            )
        )
        self.assertDictEqual(_round_result_dict(result_dict), expected_rounded_dict)

    def test_two_sided_ttest_missing_variance(self):
        stat_a = SampleMeanStatistic(sum=1396.87, sum_squares=52377.9767, n=2)
        stat_b = SampleMeanStatistic(sum=2422.7, sum_squares=134698.29, n=3461)
        default_output = TwoSidedTTest(
            [(stat_a, stat_b)], self.frequentist_config_rel
        )._default_output(ZERO_NEGATIVE_VARIANCE_MESSAGE)
        result_output = TwoSidedTTest(
            [(stat_a, stat_b)], self.frequentist_config_rel
        ).compute_result()
        self.assertEqual(default_output, result_output)

    def test_two_sided_ttest_test_runs_ratio_ra(self):
        stat_a = RegressionAdjustedRatioStatistic(
            n=100,
            m_statistic_post=SampleMeanStatistic(
                n=100, sum=485.112236689623, sum_squares=2715.484666118136
            ),
            d_statistic_post=SampleMeanStatistic(
                n=100, sum=679.9093275844917, sum_squares=4939.424001640236
            ),
            m_statistic_pre=SampleMeanStatistic(
                n=100, sum=192.59138069991536, sum_squares=460.076026390857
            ),
            d_statistic_pre=SampleMeanStatistic(
                n=100, sum=290.1398399750233, sum_squares=920.9461385038898
            ),
            m_post_m_pre_sum_of_products=1113.6215759318352,
            d_post_d_pre_sum_of_products=2130.9404074446747,
            m_pre_d_pre_sum_of_products=634.239482353647,
            m_post_d_post_sum_of_products=3602.146836776702,
            m_post_d_pre_sum_of_products=1559.2878434944676,
            m_pre_d_post_sum_of_products=1460.3181079276983,
            theta=None,
        )
        stat_b = RegressionAdjustedRatioStatistic(
            n=100,
            m_statistic_post=SampleMeanStatistic(
                n=100, sum=514.7757826608777, sum_squares=2994.897482705013
            ),
            d_statistic_post=SampleMeanStatistic(
                n=100, sum=705.4090874383759, sum_squares=5291.36604146392
            ),
            m_statistic_pre=SampleMeanStatistic(
                n=100, sum=206.94157227402536, sum_squares=514.2903702246757
            ),
            d_statistic_pre=SampleMeanStatistic(
                n=100, sum=302.54389139107326, sum_squares=994.4506208125663
            ),
            m_post_m_pre_sum_of_products=1237.0953021125997,
            d_post_d_pre_sum_of_products=2292.081739775257,
            m_pre_d_pre_sum_of_products=698.4173425817908,
            m_post_d_post_sum_of_products=3918.1561431600717,
            m_post_d_pre_sum_of_products=1701.0287270040265,
            m_pre_d_post_sum_of_products=1604.0759503266522,
            theta=None,
        )
        result_dict = asdict(
            TwoSidedTTest(
                [(stat_a, stat_b)], self.frequentist_config_rel
            ).compute_result()
        )
        expected_dict = asdict(
            FrequentistTestResult(
                expected=-0.0007,
                ci=(-0.00841, 0.00700),
                uplift=Uplift(dist="normal", mean=-0.0007, stddev=0.00391),
                errorMessage=None,
                pValue=0.85771,
                pValueErrorMessage=None,
                effectMoments=None,
            )
        )
        self.assertDictEqual(_round_result_dict(result_dict), expected_dict)


class TestSequentialTTest(TestCase):
    def test_sequential_test_runs(self):
        stat_a = SampleMeanStatistic(sum=1396.87, sum_squares=52377.9767, n=3000)
        stat_b = SampleMeanStatistic(sum=2422.7, sum_squares=134698.29, n=3461)
        config = SequentialConfig(sequential_tuning_parameter=1000)
        result_dict = asdict(
            SequentialTwoSidedTTest([(stat_a, stat_b)], config).compute_result()
        )
        expected_dict = asdict(
            FrequentistTestResult(
                expected=0.50336,
                ci=(-0.55844, 1.56516),
                uplift=Uplift("normal", 0.50336, 0.33341),
                pValue=1,
                errorMessage=None,
                pValueErrorMessage=None,
                effectMoments=None,
            )
        )

        self.assertEqual(_round_result_dict(result_dict), expected_dict)

    def test_sequential_test_runs_prop(self):
        stat_a = ProportionStatistic(sum=1396, n=3000)
        stat_b = ProportionStatistic(sum=2422, n=3461)
        result_dict = asdict(
            SequentialTwoSidedTTest([(stat_a, stat_b)]).compute_result()
        )
        expected_dict = asdict(
            FrequentistTestResult(
                expected=0.50386,
                ci=(0.40098, 0.60675),
                uplift=Uplift("normal", 0.50386, 0.03386),
                pValue=0.0,
                pValueErrorMessage=None,
                errorMessage=None,
                effectMoments=None,
            )
        )
        self.assertEqual(_round_result_dict(result_dict), expected_dict)

    def test_sequential_test_runs_ra(self):
        stat_a_pre = SampleMeanStatistic(sum=16.87, sum_squares=527.9767, n=3000)
        stat_b_pre = SampleMeanStatistic(sum=22.7, sum_squares=1348.29, n=3461)
        stat_a_post = SampleMeanStatistic(sum=1396.87, sum_squares=52377.9767, n=3000)
        stat_b_post = SampleMeanStatistic(sum=2422.7, sum_squares=134698.29, n=3461)
        stat_a_ra = RegressionAdjustedStatistic(
            n=3000,
            post_statistic=stat_a_post,
            pre_statistic=stat_a_pre,
            post_pre_sum_of_products=1,
            theta=None,
        )
        stat_b_ra = RegressionAdjustedStatistic(
            n=3461,
            post_statistic=stat_b_post,
            pre_statistic=stat_b_pre,
            post_pre_sum_of_products=1,
            theta=None,
        )
        result_dict = asdict(
            SequentialTwoSidedTTest([(stat_a_ra, stat_b_ra)]).compute_result()
        )
        expected_dict = asdict(
            FrequentistTestResult(
                expected=0.50338,
                ci=(-0.50969, 1.51646),
                uplift=Uplift("normal", 0.50338, 0.33341),
                pValue=1,
                pValueErrorMessage=None,
                errorMessage=None,
                effectMoments=None,
            )
        )

        self.assertEqual(_round_result_dict(result_dict), expected_dict)

    def test_sequential_test_runs_ratio_ra(self):
        stat_a = RegressionAdjustedRatioStatistic(
            n=100,
            m_statistic_post=SampleMeanStatistic(
                n=100, sum=485.112236689623, sum_squares=2715.484666118136
            ),
            d_statistic_post=SampleMeanStatistic(
                n=100, sum=679.9093275844917, sum_squares=4939.424001640236
            ),
            m_statistic_pre=SampleMeanStatistic(
                n=100, sum=192.59138069991536, sum_squares=460.076026390857
            ),
            d_statistic_pre=SampleMeanStatistic(
                n=100, sum=290.1398399750233, sum_squares=920.9461385038898
            ),
            m_post_m_pre_sum_of_products=1113.6215759318352,
            d_post_d_pre_sum_of_products=2130.9404074446747,
            m_pre_d_pre_sum_of_products=634.239482353647,
            m_post_d_post_sum_of_products=3602.146836776702,
            m_post_d_pre_sum_of_products=1559.2878434944676,
            m_pre_d_post_sum_of_products=1460.3181079276983,
            theta=None,
        )
        stat_b = RegressionAdjustedRatioStatistic(
            n=100,
            m_statistic_post=SampleMeanStatistic(
                n=100, sum=514.7757826608777, sum_squares=2994.897482705013
            ),
            d_statistic_post=SampleMeanStatistic(
                n=100, sum=705.4090874383759, sum_squares=5291.36604146392
            ),
            m_statistic_pre=SampleMeanStatistic(
                n=100, sum=206.94157227402536, sum_squares=514.2903702246757
            ),
            d_statistic_pre=SampleMeanStatistic(
                n=100, sum=302.54389139107326, sum_squares=994.4506208125663
            ),
            m_post_m_pre_sum_of_products=1237.0953021125997,
            d_post_d_pre_sum_of_products=2292.081739775257,
            m_pre_d_pre_sum_of_products=698.4173425817908,
            m_post_d_post_sum_of_products=3918.1561431600717,
            m_post_d_pre_sum_of_products=1701.0287270040265,
            m_pre_d_post_sum_of_products=1604.0759503266522,
            theta=None,
        )
        result_dict = asdict(
            SequentialTwoSidedTTest([(stat_a, stat_b)]).compute_result()
        )
        expected_dict = asdict(
            FrequentistTestResult(
                expected=-0.0007,
                ci=(-0.02063, 0.01923),
                uplift=Uplift(dist="normal", mean=-0.0007, stddev=0.00391),
                errorMessage=None,
                pValue=1.0,
                pValueErrorMessage=None,
                effectMoments=None,
            )
        )
        self.assertEqual(_round_result_dict(result_dict), expected_dict)

    def test_sequential_test_tuning_as_expected(self):
        stat_a = SampleMeanStatistic(sum=1396.87, sum_squares=52377.9767, n=3000)
        stat_b = SampleMeanStatistic(sum=2422.7, sum_squares=134698.29, n=3461)
        config_below_n = SequentialConfig(sequential_tuning_parameter=10)
        result_below = SequentialTwoSidedTTest(
            [(stat_a, stat_b)], config_below_n
        ).compute_result()

        config_near_n = SequentialConfig(sequential_tuning_parameter=6461)
        result_near = SequentialTwoSidedTTest(
            [(stat_a, stat_b)], config_near_n
        ).compute_result()

        config_above_n = SequentialConfig(sequential_tuning_parameter=10000)
        result_above = SequentialTwoSidedTTest(
            [(stat_a, stat_b)], config_above_n
        ).compute_result()

        # Way underestimating should be worse here
        self.assertTrue(
            (result_below.ci[0] < result_above.ci[0])  # type: ignore
            and (result_below.ci[1] > result_above.ci[1])  # type: ignore
        )
        # And estimating well should be both
        self.assertTrue(
            (result_below.ci[0] < result_near.ci[0])  # type: ignore
            and (result_below.ci[1] > result_near.ci[1])  # type: ignore
        )
        self.assertTrue(
            (result_above.ci[0] < result_near.ci[0])  # type: ignore
            and (result_above.ci[1] > result_near.ci[1])  # type: ignore
        )


class TestOneSidedGreaterTTest(TestCase):
    def setUp(self):
        self.stat_a = SampleMeanStatistic(sum=1396.87, sum_squares=52377.9767, n=3000)
        self.stat_b = SampleMeanStatistic(sum=2422.7, sum_squares=134698.29, n=3461)

    def test_one_sided_ttest(self):
        result_dict = asdict(
            OneSidedTreatmentGreaterTTest([(self.stat_a, self.stat_b)]).compute_result()
        )
        expected_rounded_dict = asdict(
            FrequentistTestResult(
                expected=0.5033610858562358,
                ci=(-0.045136675850396046, np.inf),
                uplift=Uplift(
                    dist="normal", mean=0.5033610858562358, stddev=0.3334122146400735
                ),
                errorMessage=None,
                pValue=0.06558262868467746,
                pValueErrorMessage=None,
                effectMoments=None,
            )
        )
        self.assertDictEqual(
            _round_result_dict(result_dict), _round_result_dict(expected_rounded_dict)
        )

    def test_one_sided_ttest_absolute(self):
        result_dict = asdict(
            OneSidedTreatmentGreaterTTest(
                [(self.stat_a, self.stat_b)],
                FrequentistConfig(difference_type="absolute"),
            ).compute_result()
        )
        expected_rounded_dict = asdict(
            FrequentistTestResult(
                expected=0.23437666666666668,
                ci=(0.020791480063255735, np.inf),
                uplift=Uplift(
                    dist="normal", mean=0.23437666666666668, stddev=0.12983081254184736
                ),
                errorMessage=None,
                pValue=0.03554272489873023,
                pValueErrorMessage=None,
                effectMoments=None,
            )
        )
        self.assertDictEqual(
            _round_result_dict(result_dict), _round_result_dict(expected_rounded_dict)
        )


class TestOneSidedLesserTTest(TestCase):
    def setUp(self):
        self.stat_a = SampleMeanStatistic(sum=1396.87, sum_squares=52377.9767, n=3000)
        self.stat_b = SampleMeanStatistic(sum=2422.7, sum_squares=134698.29, n=3461)

    def test_one_sided_ttest(self):
        result_dict = asdict(
            OneSidedTreatmentLesserTTest([(self.stat_a, self.stat_b)]).compute_result()
        )
        expected_rounded_dict = asdict(
            FrequentistTestResult(
                expected=0.5033610858562358,
                ci=(-np.inf, 1.0518588475628676),
                uplift=Uplift(
                    dist="normal", mean=0.5033610858562358, stddev=0.3334122146400735
                ),
                errorMessage=None,
                pValue=0.9344173713153225,
                pValueErrorMessage=None,
                effectMoments=None,
            )
        )
        self.assertDictEqual(
            _round_result_dict(result_dict), _round_result_dict(expected_rounded_dict)
        )

    def test_one_sided_ttest_absolute(self):
        result_dict = asdict(
            OneSidedTreatmentLesserTTest(
                [(self.stat_a, self.stat_b)],
                FrequentistConfig(difference_type="absolute"),
            ).compute_result()
        )
        expected_rounded_dict = asdict(
            FrequentistTestResult(
                expected=0.23437666666666668,
                ci=(-np.inf, 0.44796185327007765),
                uplift=Uplift(
                    dist="normal", mean=0.23437666666666668, stddev=0.12983081254184736
                ),
                errorMessage=None,
                pValue=0.9644572751012698,
                pValueErrorMessage=None,
                effectMoments=None,
            )
        )
        self.assertDictEqual(
            _round_result_dict(result_dict), _round_result_dict(expected_rounded_dict)
        )


class TestSequentialOneSidedGreaterTTest(TestCase):
    def setUp(self):
        self.stat_a = SampleMeanStatistic(sum=1396.87, sum_squares=52377.9767, n=3000)
        self.stat_b = SampleMeanStatistic(sum=2422.7, sum_squares=134698.29, n=3461)

    def test_one_sided_ttest(self):
        result_dict = asdict(
            SequentialOneSidedTreatmentGreaterTTest(
                [(self.stat_a, self.stat_b)]
            ).compute_result()
        )
        expected_rounded_dict = asdict(
            FrequentistTestResult(
                expected=0.5033610858562358,
                ci=(-0.42356454602790883, np.inf),
                uplift=Uplift(
                    dist="normal", mean=0.5033610858562358, stddev=0.3334122146400735
                ),
                errorMessage=None,
                pValue=0.4999,
                pValueErrorMessage=None,
                effectMoments=None,
            )
        )
        self.assertDictEqual(
            _round_result_dict(result_dict), _round_result_dict(expected_rounded_dict)
        )

    def test_one_sided_ttest_absolute(self):
        result_dict = asdict(
            SequentialOneSidedTreatmentGreaterTTest(
                [(self.stat_a, self.stat_b)],
                SequentialConfig(difference_type="absolute"),
            ).compute_result()
        )
        expected_rounded_dict = asdict(
            FrequentistTestResult(
                expected=0.23437666666666668,
                ci=(-0.12656844172804982, np.inf),
                uplift=Uplift(
                    dist="normal", mean=0.23437666666666668, stddev=0.12983081254184736
                ),
                errorMessage=None,
                pValue=0.46316491943359384,
                pValueErrorMessage=None,
                effectMoments=None,
            )
        )
        self.assertDictEqual(
            _round_result_dict(result_dict), _round_result_dict(expected_rounded_dict)
        )


class TestSequentialOneSidedLesserTTest(TestCase):
    def setUp(self):
        self.stat_a = SampleMeanStatistic(sum=1396.87, sum_squares=52377.9767, n=3000)
        self.stat_b = SampleMeanStatistic(sum=2422.7, sum_squares=134698.29, n=3461)

    def test_one_sided_ttest(self):
        result_dict = asdict(
            SequentialOneSidedTreatmentLesserTTest(
                [(self.stat_a, self.stat_b)]
            ).compute_result()
        )
        expected_rounded_dict = asdict(
            FrequentistTestResult(
                expected=0.5033610858562358,
                ci=(-np.inf, 1.4302867177403806),
                uplift=Uplift(
                    dist="normal", mean=0.5033610858562358, stddev=0.3334122146400735
                ),
                errorMessage=None,
                pValue=0.4999,
                pValueErrorMessage=None,
                effectMoments=None,
            )
        )
        self.assertDictEqual(
            _round_result_dict(result_dict), _round_result_dict(expected_rounded_dict)
        )

    def test_one_sided_ttest_absolute(self):
        result_dict = asdict(
            SequentialOneSidedTreatmentLesserTTest(
                [(self.stat_a, self.stat_b)],
                SequentialConfig(difference_type="absolute"),
            ).compute_result()
        )
        expected_rounded_dict = asdict(
            FrequentistTestResult(
                expected=0.23437666666666668,
                ci=(-np.inf, 0.5953217750613832),
                uplift=Uplift(
                    dist="normal", mean=0.23437666666666668, stddev=0.12983081254184736
                ),
                errorMessage=None,
                pValue=0.4999,
                pValueErrorMessage=None,
                effectMoments=None,
            )
        )
        self.assertDictEqual(
            _round_result_dict(result_dict), _round_result_dict(expected_rounded_dict)
        )


class TestScaledImpactSubUnitCluster(TestCase):
    """Sub-unit cluster mean/proportion metrics are analyzed as ratios but are
    still scalable, using the sub-unit count rather than the cluster count."""

    def setUp(self):
        # cluster = unit of analysis (n), sub-units carried in the denominator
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

    def _result(self, difference_type, scale_by_sub_unit_count=True, **overrides):
        config = FrequentistConfig(
            difference_type=difference_type,
            total_users=self.total_users,
            traffic_percentage=1.0,
            phase_length_days=1.0,
            **overrides,
        )
        test = TwoSidedTTest([(self.stat_a, self.stat_b)], config)
        test.total_sub_units = self.total_sub_units
        test.scale_by_sub_unit_count = scale_by_sub_unit_count
        return test.compute_result()

    def test_scales_by_sub_unit_count(self):
        absolute = self._result("absolute")
        scaled = self._result("scaled")
        self.assertIsNone(scaled.errorMessage)
        self.assertAlmostEqual(absolute.expected, 0.1)
        # Scaled by sub-units (1020), not clusters (200)
        self.assertAlmostEqual(
            scaled.expected, absolute.expected * self.total_sub_units
        )
        self.assertNotAlmostEqual(scaled.expected, absolute.expected * self.total_users)
        assert scaled.ci is not None and absolute.ci is not None
        scaled_lo, scaled_hi = scaled.ci
        abs_lo, abs_hi = absolute.ci
        assert (
            scaled_lo is not None
            and scaled_hi is not None
            and abs_lo is not None
            and abs_hi is not None
        )
        self.assertAlmostEqual(scaled_lo, abs_lo * self.total_sub_units)
        self.assertAlmostEqual(scaled_hi, abs_hi * self.total_sub_units)
        self.assertAlmostEqual(
            scaled.uplift.stddev, absolute.uplift.stddev * self.total_sub_units
        )

    def test_ratio_ra_scales_by_sub_unit_count(self):
        stat_a = RegressionAdjustedRatioStatistic(
            n=100,
            m_statistic_post=SampleMeanStatistic(
                n=100, sum=485.112236689623, sum_squares=2715.484666118136
            ),
            d_statistic_post=SampleMeanStatistic(
                n=100, sum=679.9093275844917, sum_squares=4939.424001640236
            ),
            m_statistic_pre=SampleMeanStatistic(
                n=100, sum=192.59138069991536, sum_squares=460.076026390857
            ),
            d_statistic_pre=SampleMeanStatistic(
                n=100, sum=290.1398399750233, sum_squares=920.9461385038898
            ),
            m_post_m_pre_sum_of_products=1113.6215759318352,
            d_post_d_pre_sum_of_products=2130.9404074446747,
            m_pre_d_pre_sum_of_products=634.239482353647,
            m_post_d_post_sum_of_products=3602.146836776702,
            m_post_d_pre_sum_of_products=1559.2878434944676,
            m_pre_d_post_sum_of_products=1460.3181079276983,
            theta=None,
        )
        stat_b = RegressionAdjustedRatioStatistic(
            n=100,
            m_statistic_post=SampleMeanStatistic(
                n=100, sum=514.7757826608777, sum_squares=2994.897482705013
            ),
            d_statistic_post=SampleMeanStatistic(
                n=100, sum=705.4090874383759, sum_squares=5291.36604146392
            ),
            m_statistic_pre=SampleMeanStatistic(
                n=100, sum=206.94157227402536, sum_squares=514.2903702246757
            ),
            d_statistic_pre=SampleMeanStatistic(
                n=100, sum=302.54389139107326, sum_squares=994.4506208125663
            ),
            m_post_m_pre_sum_of_products=1237.0953021125997,
            d_post_d_pre_sum_of_products=2292.081739775257,
            m_pre_d_pre_sum_of_products=698.4173425817908,
            m_post_d_post_sum_of_products=3918.1561431600717,
            m_post_d_pre_sum_of_products=1701.0287270040265,
            m_pre_d_post_sum_of_products=1604.0759503266522,
            theta=None,
        )

        def scaled_test(difference_type):
            config = FrequentistConfig(difference_type=difference_type, total_users=200)
            test = TwoSidedTTest([(stat_a, stat_b)], config)
            test.total_sub_units = 1000
            test.scale_by_sub_unit_count = True
            return test.compute_result()

        absolute = scaled_test("absolute")
        scaled = scaled_test("scaled")
        self.assertIsNone(scaled.errorMessage)
        self.assertAlmostEqual(scaled.expected, absolute.expected * 1000)

    def test_errors_when_flag_not_set(self):
        result = self._result("scaled", scale_by_sub_unit_count=False)
        self.assertIsNotNone(result.errorMessage)


class TestEffectMoments(TestCase):
    def setUp(self):
        self.stat_a = SampleMeanStatistic(sum=1396.87, sum_squares=52377.9767, n=3000)
        self.stat_b = SampleMeanStatistic(sum=2422.7, sum_squares=134698.29, n=3461)

    def _result(self, difference_type, total_users=None):
        config = FrequentistConfig(
            difference_type=difference_type, total_users=total_users
        )
        return TwoSidedTTest([(self.stat_a, self.stat_b)], config).compute_result()

    def test_matches_uplift(self):
        for difference_type in ["relative", "absolute", "scaled"]:
            result = self._result(difference_type, total_users=6461)
            self.assertIsNone(result.errorMessage)
            assert result.effectMoments is not None
            self.assertEqual(result.effectMoments.pointEstimate, result.uplift.mean)
            self.assertEqual(result.effectMoments.standardError, result.uplift.stddev)

    def test_unchanged_by_sequential_testing(self):
        fixed = self._result("relative")
        sequential = SequentialTwoSidedTTest(
            [(self.stat_a, self.stat_b)]
        ).compute_result()
        self.assertIsNotNone(fixed.effectMoments)
        self.assertEqual(sequential.effectMoments, fixed.effectMoments)
        self.assertNotEqual(sequential.ci, fixed.ci)

    def test_absent_from_default_output(self):
        stat_a = SampleMeanStatistic(sum=1396.87, sum_squares=52377.9767, n=2)
        no_variance = TwoSidedTTest([(stat_a, self.stat_b)]).compute_result()
        self.assertEqual(no_variance.errorMessage, ZERO_NEGATIVE_VARIANCE_MESSAGE)
        self.assertIsNone(no_variance.effectMoments)

        unscalable = self._result("scaled")
        self.assertIsNotNone(unscalable.errorMessage)
        self.assertIsNone(unscalable.effectMoments)


def mean_stat(x: np.ndarray) -> SampleMeanStatistic:
    return SampleMeanStatistic(
        n=len(x), sum=float(x.sum()), sum_squares=float((x**2).sum())
    )


def cuped_stat(post: np.ndarray, pre: np.ndarray) -> RegressionAdjustedStatistic:
    return RegressionAdjustedStatistic(
        n=len(post),
        post_statistic=mean_stat(post),
        pre_statistic=mean_stat(pre),
        post_pre_sum_of_products=float((post * pre).sum()),
        theta=None,
    )


def ratio_stat(m: np.ndarray, d: np.ndarray) -> RatioStatistic:
    return RatioStatistic(
        n=len(m),
        m_statistic=mean_stat(m),
        d_statistic=mean_stat(d),
        m_d_sum_of_products=float((m * d).sum()),
    )


class TestWelchMatchesScipy(TestCase):
    """Absolute effects must equal scipy's Welch t-test on the raw data."""

    def setUp(self):
        rng = np.random.default_rng(20261210)
        self.a = rng.normal(10, 2, 400)
        self.b = rng.normal(10.3, 3, 250)

    def check(self, test_class, alternative, alpha):
        config = FrequentistConfig(difference_type="absolute", alpha=alpha)
        result = test_class(
            [(mean_stat(self.a), mean_stat(self.b))], config
        ).compute_result()
        ref = ttest_ind(self.b, self.a, equal_var=False, alternative=alternative)
        ref_ci = ref.confidence_interval(confidence_level=1 - alpha)
        self.assertAlmostEqual(result.expected, self.b.mean() - self.a.mean(), 10)
        self.assertAlmostEqual(result.pValue, ref.pvalue, 10)
        for got, want in zip(result.ci, ref_ci):
            if np.isinf(want):
                self.assertEqual(got, want)
            else:
                self.assertAlmostEqual(got, want, 8)

    def test_two_sided(self):
        for alpha in (0.05, 0.1):
            self.check(TwoSidedTTest, "two-sided", alpha)

    def test_one_sided_greater(self):
        for alpha in (0.05, 0.1):
            self.check(OneSidedTreatmentGreaterTTest, "greater", alpha)

    def test_one_sided_lesser(self):
        for alpha in (0.05, 0.1):
            self.check(OneSidedTreatmentLesserTTest, "less", alpha)


class TestStandardErrorsMatchSimulation(TestCase):
    """The delta-method standard errors for relative, CUPED and ratio effects
    must match the spread of the estimator over repeated experiments.

    The estimators are recomputed here with numpy from the raw draws: relative
    lift is mean_b / mean_a - 1, CUPED uses the slope of post on pre over both
    arms, and a ratio metric is sum(m) / sum(d) in each arm. With 2,000
    simulated experiments the Monte Carlo standard deviation has a relative
    error of about 1.6%, so a 6% tolerance leaves room for noise but not for a
    missing variance or covariance term.
    """

    num_experiments = 2000
    num_checked = 25
    n_a = 400
    n_b = 300
    rtol = 0.06

    @classmethod
    def setUpClass(cls):
        rng = np.random.default_rng(20261211)
        shape_a = (cls.num_experiments, cls.n_a)
        shape_b = (cls.num_experiments, cls.n_b)

        # mean and CUPED metrics: post = 2 + 0.8 * pre + noise, true lift 0.5
        cls.pre_a = rng.normal(10, 3, shape_a)
        cls.pre_b = rng.normal(10, 3, shape_b)
        cls.post_a = 2 + 0.8 * cls.pre_a + rng.normal(0, 2, shape_a)
        cls.post_b = 2.5 + 0.8 * cls.pre_b + rng.normal(0, 2, shape_b)

        # ratio metric: numerator correlated with a count denominator
        cls.d_a = rng.poisson(3, shape_a) + 1.0
        cls.d_b = rng.poisson(3, shape_b) + 1.0
        cls.m_a = 2.0 * cls.d_a + rng.normal(0, 1, shape_a)
        cls.m_b = 2.2 * cls.d_b + rng.normal(0, 1, shape_b)

        mean_a = cls.post_a.mean(axis=1)
        mean_b = cls.post_b.mean(axis=1)
        pre = np.hstack([cls.pre_a, cls.pre_b])
        post = np.hstack([cls.post_a, cls.post_b])
        pre_c = pre - pre.mean(axis=1, keepdims=True)
        post_c = post - post.mean(axis=1, keepdims=True)
        cls.theta = (pre_c * post_c).sum(axis=1) / (pre_c**2).sum(axis=1)
        cuped_diff = (mean_b - cls.theta * cls.pre_b.mean(axis=1)) - (
            mean_a - cls.theta * cls.pre_a.mean(axis=1)
        )
        ratio_a = cls.m_a.sum(axis=1) / cls.d_a.sum(axis=1)
        ratio_b = cls.m_b.sum(axis=1) / cls.d_b.sum(axis=1)

        cls.estimates = {
            "relative": mean_b / mean_a - 1,
            "cuped_absolute": cuped_diff,
            "cuped_relative": cuped_diff / np.abs(mean_a),
            "ratio_absolute": ratio_b - ratio_a,
            "ratio_relative": ratio_b / ratio_a - 1,
        }

    def stats_for(self, name, i):
        if name == "relative":
            return mean_stat(self.post_a[i]), mean_stat(self.post_b[i])
        if name.startswith("cuped"):
            return (
                cuped_stat(self.post_a[i], self.pre_a[i]),
                cuped_stat(self.post_b[i], self.pre_b[i]),
            )
        return ratio_stat(self.m_a[i], self.d_a[i]), ratio_stat(
            self.m_b[i], self.d_b[i]
        )

    def check(self, name):
        difference_type = "absolute" if name.endswith("absolute") else "relative"
        config = FrequentistConfig(difference_type=difference_type)
        standard_errors = []
        for i in range(self.num_checked):
            stat_a, stat_b = self.stats_for(name, i)
            result = TwoSidedTTest([(stat_a, stat_b)], config).compute_result()
            self.assertAlmostEqual(result.expected, self.estimates[name][i], 10)
            standard_errors.append(result.uplift.stddev)
        simulated_sd = np.std(self.estimates[name], ddof=1)
        self.assertLess(abs(np.mean(standard_errors) / simulated_sd - 1), self.rtol)

    def test_relative(self):
        self.check("relative")

    def test_cuped_absolute(self):
        self.check("cuped_absolute")

    def test_cuped_relative(self):
        self.check("cuped_relative")

    def test_ratio_absolute(self):
        self.check("ratio_absolute")

    def test_ratio_relative(self):
        self.check("ratio_relative")

    def test_cuped_theta_is_pooled_slope(self):
        test = TwoSidedTTest(
            [
                (
                    cuped_stat(self.post_a[0], self.pre_a[0]),
                    cuped_stat(self.post_b[0], self.pre_b[0]),
                )
            ],
            FrequentistConfig(difference_type="absolute"),
        )
        slope = np.polyfit(
            np.concatenate([self.pre_a[0], self.pre_b[0]]),
            np.concatenate([self.post_a[0], self.post_b[0]]),
            1,
        )[0]
        self.assertAlmostEqual(test.stat_a.theta, slope, 10)
        self.assertAlmostEqual(test.stat_b.theta, slope, 10)


class TestSequentialIntervals(TestCase):
    """Sequential intervals must keep their coverage when checked at every look,
    which a fixed-horizon interval does not.
    """

    def test_coverage_over_all_looks(self):
        rng = np.random.default_rng(20261212)
        num_experiments, n_per_arm, num_looks = 1000, 2000, 40
        alpha, tuning = 0.05, 5000
        true_diff = 0.2
        a = rng.normal(1, 2, (num_experiments, n_per_arm))
        b = rng.normal(1 + true_diff, 3, (num_experiments, n_per_arm))
        sum_a, sum_b = a.cumsum(axis=1), b.cumsum(axis=1)
        sum_sq_a, sum_sq_b = (a**2).cumsum(axis=1), (b**2).cumsum(axis=1)
        looks = np.linspace(n_per_arm / num_looks, n_per_arm, num_looks).astype(int)

        missed_sequential = np.zeros(num_experiments, dtype=bool)
        missed_fixed = np.zeros(num_experiments, dtype=bool)
        for n in looks:
            mean_a, mean_b = sum_a[:, n - 1] / n, sum_b[:, n - 1] / n
            var_a = (sum_sq_a[:, n - 1] - n * mean_a**2) / (n - 1)
            var_b = (sum_sq_b[:, n - 1] - n * mean_b**2) / (n - 1)
            se2 = (var_a + var_b) / n
            error = np.abs(mean_b - mean_a - true_diff)
            # gbstats passes the pooled sample size and se^2 * n as the variance
            halfwidth = sequential_interval_halfwidth(se2 * 2 * n, 2 * n, tuning, alpha)
            missed_sequential |= error > halfwidth
            missed_fixed |= error > norm.ppf(1 - alpha / 2) * np.sqrt(se2)

        # standard error of a 5% rate over 1,000 experiments is about 0.7%
        self.assertLess(missed_sequential.mean(), alpha + 0.02)
        # peeking at a fixed-horizon interval 40 times misses far more often
        self.assertGreater(missed_fixed.mean(), 3 * alpha)

    def test_p_value_equals_alpha_at_interval_bounds(self):
        # The interval is the set of effects the sequential test does not
        # reject, so testing against either bound must give p = alpha.
        rng = np.random.default_rng(20261213)
        stats = [
            (mean_stat(rng.normal(5, 2, 3000)), mean_stat(rng.normal(5.2, 2, 3000)))
        ]
        for alpha in (0.05, 0.1):
            ci = (
                SequentialTwoSidedTTest(
                    stats, SequentialConfig(difference_type="absolute", alpha=alpha)
                )
                .compute_result()
                .ci
            )
            for bound in ci:
                config = SequentialConfig(
                    difference_type="absolute", alpha=alpha, test_value=bound
                )
                result = SequentialTwoSidedTTest(stats, config).compute_result()
                self.assertAlmostEqual(result.pValue, alpha, 8)


if __name__ == "__main__":
    unittest_main()
