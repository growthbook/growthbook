from abc import ABC, abstractmethod
from typing import List, Optional, Sequence, Tuple, Literal, Union
from pydantic.dataclasses import dataclass

import numpy as np
import operator
import dataclasses
from functools import reduce, cached_property
from gbstats.models.results import (
    EffectMomentsResponse,
    EffectMomentsResult,
    RealizedSettings,
    TestResult,
)
from gbstats.utils import multinomial_covariance


from gbstats.messages import (
    ZERO_NEGATIVE_VARIANCE_MESSAGE,
    BASELINE_VARIATION_ZERO_MESSAGE,
)

from gbstats.models.statistics import (
    ProportionStatistic,
    SampleMeanStatistic,
    RegressionAdjustedStatistic,
    RegressionAdjustedRatioStatistic,
    RatioStatistic,
    ScaledImpactStatistic,
    SummableStatistic,
    SwitchbackMeanStatistic,
    SwitchbackRatioStatistic,
    SwitchbackStatistic,
    TestStatistic,
    combine_switchback_n_periods,
    combined_switchback_n_scored,
    switchback_scaling_observations,
    create_theta_adjusted_statistics,
    switchback_ratio_covariance_matrix,
)
from gbstats.models.settings import DifferenceType
from gbstats.utils import (
    isinstance_union,
    frequentist_diff,
    frequentist_variance,
    invert_symmetric_matrix,
)


# Configs
@dataclass
class EffectMomentsConfig:
    difference_type: Literal["relative", "absolute"] = "relative"


@dataclass
class BaseConfig:
    difference_type: DifferenceType = "relative"
    traffic_percentage: float = 1
    phase_length_days: float = 1
    total_users: Optional[int] = None
    alpha: float = 0.05
    post_stratify: bool = False
    switchback_burn_in_prop: float = 0.0
    switchback_burn_out_prop: float = 0.0
    # Length of one switchback period, in days. Used to turn the per-period
    # switchback effect into a per-day effect for scaled impact.
    switchback_period_length_days: float = 0.0
    switchback_reverse: bool = False


@staticmethod
def frequentist_variance_relative_cuped(
    stat_a: RegressionAdjustedStatistic, stat_b: RegressionAdjustedStatistic
) -> float:
    den_trt = stat_b.n * stat_a.unadjusted_mean**2
    den_ctrl = stat_a.n * stat_a.unadjusted_mean**2
    if den_trt == 0 or den_ctrl == 0:
        return 0  # avoid division by zero
    theta = stat_a.theta if stat_a.theta else 0
    num_trt = (
        stat_b.post_statistic.variance
        + theta**2 * stat_b.pre_statistic.variance
        - 2 * theta * stat_b.covariance
    )
    v_trt = num_trt / den_trt
    const = -stat_b.post_statistic.mean
    num_a = stat_a.post_statistic.variance * const**2 / (stat_a.post_statistic.mean**2)
    num_b = 2 * theta * stat_a.covariance * const / stat_a.post_statistic.mean
    num_c = theta**2 * stat_a.pre_statistic.variance
    v_ctrl = (num_a + num_b + num_c) / den_ctrl
    return v_trt + v_ctrl


@staticmethod
def frequentist_variance_relative_cuped_ratio(
    stat_a: RegressionAdjustedRatioStatistic, stat_b: RegressionAdjustedRatioStatistic
) -> float:
    if stat_a.unadjusted_mean == 0 or stat_a.d_statistic_post.mean == 0:
        return 0  # avoid division by zero
    # The estimate is (mean_b - mean_a) / abs(unadjusted_mean), so its gradient
    # in the control post-period terms carries the sign of the baseline; folding
    # it into g_abs keeps the variance correct when the baseline mean is negative.
    g_abs = (stat_b.mean - stat_a.mean) * np.sign(stat_a.unadjusted_mean)
    g_rel_den = np.abs(stat_a.unadjusted_mean)
    nabla_ctrl_0_num = -(g_rel_den + g_abs) / stat_a.d_statistic_post.mean
    nabla_ctrl_0_den = g_rel_den**2
    nabla_ctrl_0 = nabla_ctrl_0_num / nabla_ctrl_0_den
    nabla_ctrl_1_num = (
        stat_a.m_statistic_post.mean * g_rel_den / stat_a.d_statistic_post.mean**2
        + stat_a.m_statistic_post.mean * g_abs / stat_a.d_statistic_post.mean**2
    )
    nabla_ctrl_1_den = g_rel_den**2
    nabla_ctrl_1 = nabla_ctrl_1_num / nabla_ctrl_1_den
    nabla_a = np.array(
        [
            nabla_ctrl_0,
            nabla_ctrl_1,
            -stat_a.nabla[2] / g_rel_den,
            -stat_a.nabla[3] / g_rel_den,
        ]
    )
    nabla_b = stat_b.nabla / g_rel_den
    return (
        nabla_a.T.dot(stat_a.lambda_matrix).dot(nabla_a) / stat_a.n
        + nabla_b.T.dot(stat_b.lambda_matrix).dot(nabla_b) / stat_b.n
    )


def frequentist_variance_all_cases(
    stat_a: TestStatistic, stat_b: TestStatistic, relative: bool
) -> float:
    if (
        isinstance(stat_a, RegressionAdjustedStatistic)
        and isinstance(stat_b, RegressionAdjustedStatistic)
        and relative
    ):
        return frequentist_variance_relative_cuped(stat_a, stat_b)
    elif (
        isinstance(stat_a, RegressionAdjustedRatioStatistic)
        and isinstance(stat_b, RegressionAdjustedRatioStatistic)
        and relative
    ):
        return frequentist_variance_relative_cuped_ratio(stat_a, stat_b)
    else:
        return frequentist_variance(
            stat_a.variance,
            stat_a.unadjusted_mean,
            stat_a.n,
            stat_b.variance,
            stat_b.unadjusted_mean,
            stat_b.n,
            relative,
        )


class EffectMoments:
    def __init__(
        self,
        stats: List[Tuple[TestStatistic, TestStatistic]],
        config: EffectMomentsConfig = EffectMomentsConfig(),
    ):
        self.stat_a, self.stat_b = sum_stats(stats)
        self.relative = config.difference_type == "relative"

    def _default_output(
        self,
        error_message: Optional[str] = None,
    ) -> EffectMomentsResult:
        """Return uninformative output when AB test analysis can't be performed
        adequately
        """
        return EffectMomentsResult(
            point_estimate=0,
            standard_error=0,
            pairwise_sample_size=0,
            error_message=error_message,
            post_stratification_applied=False,
        )

    def _has_zero_variance(self) -> bool:
        """Check if any variance is 0 or negative"""
        return (
            self.stat_a._has_zero_variance
            or self.stat_b._has_zero_variance
            or self.variance <= 0
        )

    @property
    def point_estimate(self) -> float:
        return frequentist_diff(
            self.stat_a.mean,
            self.stat_b.mean,
            self.relative,
            self.stat_a.unadjusted_mean,
        )

    @property
    def variance(self) -> float:
        return frequentist_variance_all_cases(self.stat_a, self.stat_b, self.relative)

    @property
    def scaled_impact_eligible(self) -> bool:
        return isinstance_union(self.stat_a, ScaledImpactStatistic)

    def compute_result(self) -> EffectMomentsResult:
        if self._has_zero_variance():
            return self._default_output(ZERO_NEGATIVE_VARIANCE_MESSAGE)
        if self.stat_a.mean == 0:
            return self._default_output(BASELINE_VARIATION_ZERO_MESSAGE)
        if self.stat_a.unadjusted_mean == 0:
            return self._default_output(BASELINE_VARIATION_ZERO_MESSAGE)
        if isinstance(self.stat_a, RegressionAdjustedStatistic):
            if not isinstance(self.stat_b, RegressionAdjustedStatistic):
                return self._default_output(
                    error_message="If stat_a is a RegressionAdjustedStatistic, stat_b must be as well"
                )

        if isinstance(self.stat_b, RegressionAdjustedStatistic):
            if not isinstance(self.stat_a, RegressionAdjustedStatistic):
                return self._default_output(
                    error_message="If stat_b is a RegressionAdjustedStatistic, stat_a must be as well"
                )

        return EffectMomentsResult(
            point_estimate=self.point_estimate,
            standard_error=np.sqrt(self.variance),
            pairwise_sample_size=self.stat_a.n + self.stat_b.n,
            error_message=None,
            post_stratification_applied=False,
        )


def sum_stats(
    stats: Union[
        List[Tuple[TestStatistic, TestStatistic]],
        List[Tuple[SummableStatistic, SummableStatistic]],
    ]
) -> Tuple[TestStatistic, TestStatistic]:
    stats_a, stats_b = zip(*stats)
    summable_check_a = all(isinstance(stat_a, SummableStatistic) for stat_a in stats_a)
    summable_check_b = all(isinstance(stat_b, SummableStatistic) for stat_b in stats_b)
    non_summable = len(stats_a) > 1 and (not summable_check_a or not summable_check_b)
    if non_summable:
        raise ValueError("Non-summable statistics must be of length one.")
    stats_a, stats_b = zip(*stats)
    if len(stats_a) == 1:
        return stats_a[0], stats_b[0]
    stat_a = reduce(operator.add, stats_a)
    stat_b = reduce(operator.add, stats_b)
    return stat_a, stat_b


def switchback_burn_correction_factor(
    burn_in_prop: float, burn_out_prop: float
) -> float:
    active_fraction = 1.0 - burn_in_prop - burn_out_prop
    if active_fraction <= 0:
        raise ValueError("Burn in and out proportions must sum to less than 1")
    return 1.0 / active_fraction


def switchback_absolute_impact_factor(
    burn_in_prop: float, burn_out_prop: float
) -> float:
    return 2.0 * switchback_burn_correction_factor(burn_in_prop, burn_out_prop)


def _switchback_strata_count(stat: SwitchbackMeanStatistic) -> "StrataResultCount":
    n_users = int(stat.n_users)
    return StrataResultCount(
        n=n_users,
        effect=stat.effect,
        control_mean=stat.control_mean,
        effect_cov=stat.effect_cov * n_users,
        control_mean_cov=stat.control_mean_cov * n_users,
        effect_control_mean_cov=stat.effect_control_mean_cov * n_users,
        error_message=None,
    )


def _switchback_strata_ratio(stat: SwitchbackRatioStatistic) -> "StrataResultRatio":
    n_users = int(stat.n_users)
    return StrataResultRatio(
        n=n_users,
        numerator_control_mean=stat.numerator_control_mean,
        numerator_effect=stat.numerator_effect,
        denominator_control_mean=stat.denominator_control_mean,
        denominator_effect=stat.denominator_effect,
        numerator_control_mean_cov=stat.numerator_control_mean_cov * n_users,
        numerator_effect_cov=stat.numerator_effect_cov * n_users,
        denominator_control_mean_cov=stat.denominator_control_mean_cov * n_users,
        denominator_effect_cov=stat.denominator_effect_cov * n_users,
        numerator_effect_numerator_control_mean_cov=stat.numerator_effect_numerator_control_mean_cov
        * n_users,
        numerator_effect_denominator_control_mean_cov=stat.numerator_effect_denominator_control_mean_cov
        * n_users,
        numerator_effect_denominator_effect_cov=stat.numerator_effect_denominator_effect_cov
        * n_users,
        numerator_control_mean_denominator_effect_cov=stat.numerator_control_mean_denominator_effect_cov
        * n_users,
        numerator_control_mean_denominator_control_mean_cov=stat.numerator_control_mean_denominator_control_mean_cov
        * n_users,
        denominator_effect_denominator_control_mean_cov=stat.denominator_effect_denominator_control_mean_cov
        * n_users,
        error_message=None,
    )


def switchback_moments_result(
    stats: Sequence[SwitchbackStatistic],
    relative: bool,
    post_stratify: bool = True,
    burn_in_prop: float = 0.0,
    burn_out_prop: float = 0.0,
    include_half_time_factor: bool = True,
) -> EffectMomentsResult:
    """Collapse one or more SQL-provided switchback estimator blocks to effect
    moments.
    * ``post_stratify=True``: combine via the post-stratification summary, whose
      multinomial between-strata term plus the within-stratum covariance give
      the correct post-stratified estimand.
    * ``post_stratify=False``: combine the disjoint strata into a single block
      with the statistic's n_users-weighted / law-of-total-covariance ``__add__``
      and report it as one un-stratified estimate.
    """
    valid = [s for s in stats if int(s.n_users) > 0]
    if not valid:
        return EffectMomentsResult(
            point_estimate=0,
            standard_error=0,
            pairwise_sample_size=0,
            error_message=ZERO_NEGATIVE_VARIANCE_MESSAGE,
            post_stratification_applied=False,
        )
    if not post_stratify and len(valid) > 1:
        # Post-stratification disabled: fold the disjoint strata into one block
        # using the summable switchback statistic, then report a single estimate.
        valid = [reduce(operator.add, valid)]
    if isinstance(valid[0], SwitchbackRatioStatistic):
        ratio_strata = [
            _switchback_strata_ratio(s)
            for s in valid
            if isinstance(s, SwitchbackRatioStatistic)
        ]
        summary: PostStratificationSummary = PostStratificationSummaryRatio(
            ratio_strata, relative=relative
        )
    else:
        count_strata = [
            _switchback_strata_count(s)
            for s in valid
            if isinstance(s, SwitchbackMeanStatistic)
        ]
        summary = PostStratificationSummary(count_strata, relative=relative)
    result = summary.compute_result()
    point_estimate = result.point_estimate
    standard_error = result.standard_error
    if not relative:
        factor = (
            switchback_absolute_impact_factor(burn_in_prop, burn_out_prop)
            if include_half_time_factor
            else switchback_burn_correction_factor(burn_in_prop, burn_out_prop)
        )
        point_estimate *= factor
        standard_error *= factor
    return EffectMomentsResult(
        point_estimate=point_estimate,
        standard_error=standard_error,
        pairwise_sample_size=result.pairwise_sample_size,
        error_message=result.error_message,
        post_stratification_applied=len(valid) > 1,
    )


def pool_switchback_for_display(
    stats: Sequence[SwitchbackStatistic], is_baseline: bool
) -> SwitchbackStatistic:
    """Build one display statistic from one or more switchback strata."""
    base = stats[0]
    total_users = sum(int(s.n_users) for s in stats)
    total_n = sum(int(s.n) for s in stats)
    if len(stats) == 1 or total_users <= 0:
        return dataclasses.replace(base, is_baseline=is_baseline)
    w = [int(s.n_users) / total_users for s in stats]

    def pooled(attr: str) -> float:
        return float(sum(wi * getattr(s, attr) for wi, s in zip(w, stats)))

    def pooled_cov(attr: str) -> float:
        return float(sum(wi * wi * getattr(s, attr) for wi, s in zip(w, stats)))

    # Pool the period count so (sum_k n_k) / pooled == sum_k n_k / n_periods_k:
    # the strata's per-period populations add (disjoint sub-populations running
    # concurrently).
    pooled_n_periods = combine_switchback_n_periods(
        observations=[switchback_scaling_observations(s) for s in stats],
        n_periods=[s.n_periods for s in stats],
    )
    n_scored = combined_switchback_n_scored(stats)

    if isinstance(base, SwitchbackRatioStatistic):
        return SwitchbackRatioStatistic(
            n=total_n,
            n_users=total_users,
            n_periods=pooled_n_periods,
            n_scored=n_scored,
            is_baseline=is_baseline,
            numerator_control_mean=pooled("numerator_control_mean"),
            numerator_treatment_mean=pooled("numerator_treatment_mean"),
            numerator_effect=pooled("numerator_effect"),
            denominator_control_mean=pooled("denominator_control_mean"),
            denominator_treatment_mean=pooled("denominator_treatment_mean"),
            denominator_effect=pooled("denominator_effect"),
            numerator_control_mean_cov=pooled_cov("numerator_control_mean_cov"),
            numerator_effect_cov=pooled_cov("numerator_effect_cov"),
            denominator_control_mean_cov=pooled_cov("denominator_control_mean_cov"),
            denominator_effect_cov=pooled_cov("denominator_effect_cov"),
            numerator_effect_numerator_control_mean_cov=pooled_cov(
                "numerator_effect_numerator_control_mean_cov"
            ),
            numerator_control_mean_denominator_control_mean_cov=pooled_cov(
                "numerator_control_mean_denominator_control_mean_cov"
            ),
            numerator_control_mean_denominator_effect_cov=pooled_cov(
                "numerator_control_mean_denominator_effect_cov"
            ),
            numerator_effect_denominator_control_mean_cov=pooled_cov(
                "numerator_effect_denominator_control_mean_cov"
            ),
            numerator_effect_denominator_effect_cov=pooled_cov(
                "numerator_effect_denominator_effect_cov"
            ),
            denominator_effect_denominator_control_mean_cov=pooled_cov(
                "denominator_effect_denominator_control_mean_cov"
            ),
        )
    return SwitchbackMeanStatistic(
        n=total_n,
        n_users=total_users,
        n_periods=pooled_n_periods,
        n_scored=n_scored,
        is_baseline=is_baseline,
        control_mean=pooled("control_mean"),
        treatment_mean=pooled("treatment_mean"),
        effect=pooled("effect"),
        control_mean_cov=pooled_cov("control_mean_cov"),
        treatment_mean_cov=pooled_cov("treatment_mean_cov"),
        effect_cov=pooled_cov("effect_cov"),
        effect_control_mean_cov=pooled_cov("effect_control_mean_cov"),
    )


# Tests
class BaseABTest(ABC):
    def __init__(
        self,
        stats: List[Tuple[TestStatistic, TestStatistic]],
        config: BaseConfig = BaseConfig(),
    ):
        self.stats = stats
        stats_b = [stat_b for _, stat_b in stats]
        self.is_switchback = any(
            isinstance(stat_b, SwitchbackStatistic) for stat_b in stats_b
        )
        if self.is_switchback:
            reverse = config.switchback_reverse

            def _oriented(stat: SwitchbackStatistic) -> SwitchbackStatistic:
                return stat.reversed() if reverse else stat

            self.switchback_stats_b: List[SwitchbackStatistic] = [
                _oriented(stat_b)
                for _, stat_b in stats
                if isinstance(stat_b, SwitchbackStatistic)
            ]
            switchback_stats_a = [
                _oriented(stat_a)
                for stat_a, _ in stats
                if isinstance(stat_a, SwitchbackStatistic)
            ]
            self.stat_a = pool_switchback_for_display(
                switchback_stats_a, is_baseline=True
            )
            self.stat_b = pool_switchback_for_display(
                self.switchback_stats_b, is_baseline=False
            )
        else:
            self.switchback_stats_b = []
            self.stat_a, self.stat_b = sum_stats(self.stats)
            self.stat_a, self.stat_b = create_theta_adjusted_statistics(
                self.stat_a, self.stat_b
            )
        self.config = config
        self.alpha = config.alpha
        self.relative = config.difference_type == "relative"
        self.scaled = config.difference_type == "scaled"
        self.traffic_percentage = config.traffic_percentage
        self.total_users = config.total_users
        self.total_sub_units: Optional[int] = None
        self.scale_by_sub_unit_count: bool = False
        self.phase_length_days = config.phase_length_days
        self.moments_result = self.compute_moments_result()
        self.realized_settings = RealizedSettings(
            postStratificationApplied=self.moments_result.post_stratification_applied,
        )

    def compute_moments_result(self) -> EffectMomentsResult:
        if self.is_switchback:
            return switchback_moments_result(
                self.switchback_stats_b,
                self.relative,
                self.config.post_stratify,
                self.config.switchback_burn_in_prop,
                self.config.switchback_burn_out_prop,
                include_half_time_factor=not self.scaled,
            )
        moments_config = EffectMomentsConfig(
            difference_type="relative" if self.relative else "absolute"
        )
        if self.config.post_stratify:
            summable_stats: List[Tuple[SummableStatistic, SummableStatistic]] = []
            for stat_a, stat_b in self.stats:
                if isinstance(stat_a, SummableStatistic) and isinstance(
                    stat_b, SummableStatistic
                ):
                    summable_stats.append((stat_a, stat_b))
                else:
                    raise ValueError(
                        "Post-stratification requires summable statistics."
                    )
            result = EffectMomentsPostStratification(
                summable_stats, moments_config
            ).compute_result()
            if result.error_message is None:
                return result
            return EffectMoments(
                [(self.stat_a, self.stat_b)],
                moments_config,
            ).compute_result()
        else:
            return EffectMoments(
                [(self.stat_a, self.stat_b)],
                moments_config,
            ).compute_result()

    def effect_moments_response(self, scale: float = 1) -> EffectMomentsResponse:
        return EffectMomentsResponse(
            pointEstimate=self.moments_result.point_estimate * scale,
            standardError=self.moments_result.standard_error * scale,
        )

    @property
    def n(self) -> int:
        return self.stat_a.n + self.stat_b.n

    @property
    def scaled_impact_eligible(self) -> bool:
        if self.is_switchback:
            return isinstance(self.stat_a, SwitchbackMeanStatistic) and isinstance(
                self.stat_b, SwitchbackMeanStatistic
            )
        if self.scale_by_sub_unit_count:
            eligible_types = (RatioStatistic, RegressionAdjustedRatioStatistic)
            return isinstance_union(self.stat_a, eligible_types) and isinstance_union(
                self.stat_b, eligible_types
            )
        return isinstance_union(
            self.stat_a, ScaledImpactStatistic
        ) and isinstance_union(self.stat_b, ScaledImpactStatistic)

    @property
    def switchback_observations_per_period(self) -> Optional[float]:
        """Average observations exposed per scored switchback period, across arms."""
        if not (
            isinstance(self.stat_a, (SwitchbackMeanStatistic, SwitchbackRatioStatistic))
            and isinstance(
                self.stat_b, (SwitchbackMeanStatistic, SwitchbackRatioStatistic)
            )
        ):
            return None
        per_period = 0.0
        for stat in (self.stat_a, self.stat_b):
            if stat.n_periods > 0:
                per_period += switchback_scaling_observations(stat) / stat.n_periods
        return per_period if per_period > 0 else None

    @property
    def scaled_impact_count(self) -> Optional[int]:
        if self.is_switchback:
            per_period = self.switchback_observations_per_period
            if per_period is None:
                return None
            return int(round(per_period)) or None
        count = (
            self.total_sub_units if self.scale_by_sub_unit_count else self.total_users
        )
        if not count:
            return None
        return count

    @property
    def scaled_impact_adjustment(self) -> Optional[float]:
        if self.is_switchback:
            per_period = self.switchback_observations_per_period
            if per_period is None:
                return None
            period_length_days = self.config.switchback_period_length_days
            if period_length_days <= 0:
                return None
            return per_period / (self.traffic_percentage * period_length_days)
        count = self.scaled_impact_count
        if count is None:
            return None
        return count / (self.traffic_percentage * self.phase_length_days)

    @abstractmethod
    def compute_result(self) -> TestResult:
        pass


@dataclass
class StrataResultCount:
    n: int
    effect: float
    control_mean: float
    effect_cov: float
    control_mean_cov: float
    effect_control_mean_cov: float
    error_message: Optional[str]


@dataclass
class StrataResultRatio:
    n: int
    numerator_effect: float
    numerator_control_mean: float
    denominator_effect: float
    denominator_control_mean: float
    numerator_effect_cov: float
    numerator_control_mean_cov: float
    denominator_effect_cov: float
    denominator_control_mean_cov: float
    numerator_effect_numerator_control_mean_cov: float
    numerator_effect_denominator_effect_cov: float
    numerator_effect_denominator_control_mean_cov: float
    numerator_control_mean_denominator_effect_cov: float
    numerator_control_mean_denominator_control_mean_cov: float
    denominator_effect_denominator_control_mean_cov: float
    error_message: Optional[str]


class CreateStrataResultBase(ABC):
    def __init__(self, stat_a: TestStatistic, stat_b: TestStatistic):
        self.stat_a = stat_a
        self.stat_b = stat_b

    @property
    def n_a(self) -> int:
        return self.stat_a.n

    @property
    def n_b(self) -> int:
        return self.stat_b.n

    @property
    def n(self) -> int:
        return self.n_a + self.n_b

    def _has_zero_variance(self) -> bool:
        """Check if any variance is 0 or negative"""
        return self.stat_a._has_zero_variance or self.stat_b._has_zero_variance

    @property
    @abstractmethod
    def len_alpha(self) -> int:
        """
        Number of alpha parameters
        # 1 for count
        # 2 for count CUPED
        # 2 for ratio
        # 4 for ratio CUPED
        """
        pass

    @property
    @abstractmethod
    def contrast_matrix(self) -> np.ndarray:
        pass

    @staticmethod
    def mean(contrast_matrix: np.ndarray, regression_coefs: np.ndarray) -> np.ndarray:
        return contrast_matrix.dot(regression_coefs).ravel()

    @abstractmethod
    def compute_result(self) -> Union[StrataResultCount, StrataResultRatio]:
        pass


# Algorithm 1 for count metrics
class CreateStrataResult(CreateStrataResultBase):
    def __init__(
        self,
        stat_a: Union[ProportionStatistic, SampleMeanStatistic],
        stat_b: Union[ProportionStatistic, SampleMeanStatistic],
    ):
        self.stat_a = stat_a
        self.stat_b = stat_b

    @property
    def len_alpha(self) -> int:
        return 1

    @staticmethod
    def compute_regression_coefs_covariance(
        len_alpha: int,
        n: int,
        n_a: int,
        n_b: int,
        lambda_a: np.ndarray,
        lambda_b: np.ndarray,
    ) -> np.ndarray:
        nrow_v = 2 * len_alpha
        v = np.zeros((nrow_v, nrow_v))
        v[0:len_alpha, 0:len_alpha] = lambda_b * n / n_b
        v[len_alpha : (2 * len_alpha), len_alpha : (2 * len_alpha)] = lambda_a * n / n_a
        return v

    @property
    def lambda_a(self) -> np.ndarray:
        return np.array([self.stat_a.variance])

    @property
    def lambda_b(self) -> np.ndarray:
        return np.array([self.stat_b.variance])

    @property
    def contrast_matrix(self) -> np.ndarray:
        return np.array([[0, 1], [1, -1]])

    @staticmethod
    def covariance_unadjusted(
        contrast_matrix: np.ndarray, regression_coefs_covariance: np.ndarray
    ) -> np.ndarray:
        return contrast_matrix.dot(regression_coefs_covariance).dot(contrast_matrix.T)

    @staticmethod
    def _default_output(
        error_message: Optional[str] = None,
    ) -> StrataResultCount:
        """Return uninformative output when AB test analysis can't be performed
        adequately
        """
        return StrataResultCount(
            n=0,
            effect=0,
            control_mean=0,
            effect_cov=0,
            control_mean_cov=0,
            effect_control_mean_cov=0,
            error_message=error_message,
        )

    def compute_result(self) -> StrataResultCount:
        if self._has_zero_variance():
            return self._default_output(error_message=ZERO_NEGATIVE_VARIANCE_MESSAGE)
        regression_coefs = np.array([self.stat_b.mean, self.stat_a.mean])
        regression_coefs_covariance = (
            CreateStrataResult.compute_regression_coefs_covariance(
                self.len_alpha, self.n, self.n_a, self.n_b, self.lambda_a, self.lambda_b
            )
        )
        mean = self.mean(self.contrast_matrix, regression_coefs)
        covariance = self.covariance_unadjusted(
            self.contrast_matrix, regression_coefs_covariance
        )
        return StrataResultCount(
            n=self.n,
            effect=mean[1],
            effect_cov=covariance[1, 1],
            control_mean=mean[0],
            control_mean_cov=covariance[0, 0],
            effect_control_mean_cov=covariance[0, 1],
            error_message=None,
        )


# Regression version of Algorithm 1 for count metrics
class CreateStrataResultRegressionAdjusted(CreateStrataResultBase):
    def __init__(
        self,
        stat_a: RegressionAdjustedStatistic,
        stat_b: RegressionAdjustedStatistic,
    ):
        self.stat_a = stat_a
        self.stat_b = stat_b

    @property
    def len_alpha(self) -> int:
        return 2

    @property
    def len_gamma(self) -> int:
        return 3

    @property
    def xtx(self) -> np.ndarray:
        xtx = np.zeros((self.len_gamma, self.len_gamma))
        xtx[0, 0] = self.n_a + self.n_b
        xtx[1, 1] = self.n_b
        xtx[2, 2] = (
            self.stat_a.pre_statistic.sum_squares
            + self.stat_b.pre_statistic.sum_squares
        )
        xtx[0, 1] = xtx[1, 0] = xtx[1, 1]
        xtx[0, 2] = xtx[2, 0] = (
            self.stat_a.pre_statistic.sum + self.stat_b.pre_statistic.sum
        )
        xtx[1, 2] = xtx[2, 1] = self.stat_b.pre_statistic.sum
        return xtx

    @property
    def baseline_mean(self) -> float:
        statistic_pre = self.stat_a.pre_statistic + self.stat_b.pre_statistic
        return statistic_pre.mean

    @property
    def baseline_variance(self) -> float:
        statistic_pre = self.stat_a.pre_statistic + self.stat_b.pre_statistic
        return statistic_pre.variance

    @staticmethod
    def contrast_matrix_estimated_mean(
        contrast_matrix: np.ndarray, i: int
    ) -> np.ndarray:
        return np.expand_dims(contrast_matrix[i, :], axis=1)

    @staticmethod
    def contrast_matrix_covariance(
        len_gamma: int, n: int, baseline_variance: float, i: int, j: int
    ) -> np.ndarray:
        v = np.zeros((len_gamma, len_gamma))
        if i == 0 and j == 0:
            v[2, 2] = baseline_variance / n
        return v

    @staticmethod
    def contrast_matrix_second_moment(
        contrast_matrix: np.ndarray,
        len_gamma: int,
        n: int,
        baseline_variance: float,
        i: int,
        j: int,
    ) -> np.ndarray:
        m_i = CreateStrataResultRegressionAdjusted.contrast_matrix_estimated_mean(
            contrast_matrix, i
        )
        m_j = CreateStrataResultRegressionAdjusted.contrast_matrix_estimated_mean(
            contrast_matrix, j
        )
        return CreateStrataResultRegressionAdjusted.contrast_matrix_covariance(
            len_gamma, n, baseline_variance, i, j
        ) + m_i.dot(m_j.T)

    @property
    def contrast_matrix(self) -> np.ndarray:
        m = np.zeros((2, 3))
        m[0, :] = [1, 0, self.baseline_mean]
        m[1, :] = [0, 1, 0]
        return m

    @staticmethod
    def create_coef_covariance(sigma: np.ndarray, xtx_inv: np.ndarray) -> np.ndarray:
        return np.kron(sigma, xtx_inv)

    @staticmethod
    def covariance_adjusted(
        n: int,
        coef_covariance: np.ndarray,
        contrast_matrix: np.ndarray,
        regression_coefs: np.ndarray,
        baseline_variance: float,
    ) -> np.ndarray:
        len_alpha = contrast_matrix.shape[0]
        len_gamma = regression_coefs.shape[0]
        v_alpha = np.zeros((len_alpha, len_alpha))
        for i in range(len_alpha):
            for j in range(i + 1):
                sum_1 = sum(
                    np.diag(
                        coef_covariance.dot(
                            CreateStrataResultRegressionAdjusted.contrast_matrix_second_moment(
                                contrast_matrix, len_gamma, n, baseline_variance, i, j
                            )
                        )
                    )
                )
                coefs = np.expand_dims(regression_coefs, axis=1)
                sum_2 = sum(
                    np.diag(
                        coefs.dot(coefs.T).dot(
                            CreateStrataResultRegressionAdjusted.contrast_matrix_covariance(
                                len_gamma, n, baseline_variance, i, j
                            )
                        )
                    )
                )
                v_alpha[i, j] = sum_1 + sum_2
                v_alpha[j, i] = v_alpha[i, j]
        return float(n) * v_alpha

    def _baseline_covariance_zero(self) -> bool:
        return (
            self.stat_a.pre_statistic.variance <= 0
            or self.stat_b.pre_statistic.variance <= 0
        )

    def compute_result(self) -> StrataResultCount:
        if self._has_zero_variance():
            return CreateStrataResult._default_output(
                error_message=ZERO_NEGATIVE_VARIANCE_MESSAGE
            )
        if self._baseline_covariance_zero():
            stat_a = SampleMeanStatistic(
                n=self.stat_a.n,
                sum=self.stat_a.post_statistic.sum,
                sum_squares=self.stat_a.post_statistic.sum_squares,
            )
            stat_b = SampleMeanStatistic(
                n=self.stat_b.n,
                sum=self.stat_b.post_statistic.sum,
                sum_squares=self.stat_b.post_statistic.sum_squares,
            )
            return CreateStrataResult(stat_a, stat_b).compute_result()

        xtx_inv_result = invert_symmetric_matrix(self.xtx)
        if xtx_inv_result.success and xtx_inv_result.inverse is not None:
            xtx_inv = xtx_inv_result.inverse
        else:
            return CreateStrataResult._default_output(
                error_message=xtx_inv_result.error
            )

        xty = np.array(
            [
                self.stat_a.post_statistic.sum + self.stat_b.post_statistic.sum,
                self.stat_b.post_statistic.sum,
                self.stat_a.post_pre_sum_of_products
                + self.stat_b.post_pre_sum_of_products,
            ]
        )
        regression_coefs = xtx_inv.dot(xty)
        # covariance matrix, 1 x 1 in this case
        resids_part_1 = (
            self.stat_a.post_statistic.sum_squares
            + self.stat_b.post_statistic.sum_squares
        )
        resids_part_2 = -xty.T.dot(xtx_inv).dot(xty)
        sigma = np.array((resids_part_1 + resids_part_2) / (self.n - 3))
        coef_covariance = self.create_coef_covariance(sigma, xtx_inv)
        mean = self.mean(self.contrast_matrix, regression_coefs)
        covariance = self.covariance_adjusted(
            self.n,
            coef_covariance,
            self.contrast_matrix,
            regression_coefs,
            self.baseline_variance,
        )
        return StrataResultCount(
            n=self.n,
            effect=mean[1],
            effect_cov=covariance[1, 1],
            control_mean=mean[0],
            control_mean_cov=covariance[0, 0],
            effect_control_mean_cov=covariance[0, 1],
            error_message=None,
        )


# Algorithm 1 for ratio metrics
class CreateStrataResultRatio(CreateStrataResultBase):
    def __init__(
        self,
        stat_a: RatioStatistic,
        stat_b: RatioStatistic,
    ):
        self.stat_a = stat_a
        self.stat_b = stat_b

    @property
    def len_alpha(self) -> int:
        return 2

    @property
    def lambda_a(self) -> np.ndarray:
        return np.array(
            [
                self.stat_a.m_statistic.variance,
                self.stat_a.covariance,
                self.stat_a.covariance,
                self.stat_a.d_statistic.variance,
            ]
        ).reshape(self.len_alpha, self.len_alpha)

    @property
    def lambda_b(self) -> np.ndarray:
        return np.array(
            [
                self.stat_b.m_statistic.variance,
                self.stat_b.covariance,
                self.stat_b.covariance,
                self.stat_b.d_statistic.variance,
            ]
        ).reshape(self.len_alpha, self.len_alpha)

    @property
    def contrast_matrix(self) -> np.ndarray:
        return np.array([[0, 0, 1, 0], [1, 0, -1, 0], [0, 0, 0, 1], [0, 1, 0, -1]])

    @staticmethod
    def _default_output(
        error_message: Optional[str] = None,
    ) -> StrataResultRatio:
        """Return uninformative output when AB test analysis can't be performed
        adequately
        """
        return StrataResultRatio(
            n=0,
            numerator_effect=0,
            numerator_control_mean=0,
            denominator_effect=0,
            denominator_control_mean=0,
            numerator_effect_cov=0,
            numerator_control_mean_cov=0,
            denominator_effect_cov=0,
            denominator_control_mean_cov=0,
            numerator_effect_numerator_control_mean_cov=0,
            numerator_effect_denominator_effect_cov=0,
            numerator_effect_denominator_control_mean_cov=0,
            numerator_control_mean_denominator_effect_cov=0,
            numerator_control_mean_denominator_control_mean_cov=0,
            denominator_effect_denominator_control_mean_cov=0,
            error_message=error_message,
        )

    @staticmethod
    def get_result_object(
        n: int, mean: np.ndarray, covariance: np.ndarray
    ) -> StrataResultRatio:
        return StrataResultRatio(
            n=n,
            numerator_control_mean=mean[0],
            numerator_effect=mean[1],
            denominator_control_mean=mean[2],
            denominator_effect=mean[3],
            numerator_control_mean_cov=covariance[0, 0],
            numerator_effect_cov=covariance[1, 1],
            denominator_control_mean_cov=covariance[2, 2],
            denominator_effect_cov=covariance[3, 3],
            numerator_effect_numerator_control_mean_cov=covariance[1, 0],
            numerator_effect_denominator_control_mean_cov=covariance[1, 2],
            numerator_effect_denominator_effect_cov=covariance[1, 3],
            numerator_control_mean_denominator_effect_cov=covariance[0, 3],
            numerator_control_mean_denominator_control_mean_cov=covariance[0, 2],
            denominator_effect_denominator_control_mean_cov=covariance[2, 3],
            error_message=None,
        )

    def compute_result(self) -> StrataResultRatio:
        if self._has_zero_variance():
            return self._default_output(error_message=ZERO_NEGATIVE_VARIANCE_MESSAGE)

        regression_coefs = np.array(
            [
                self.stat_b.m_statistic.mean,
                self.stat_b.d_statistic.mean,
                self.stat_a.m_statistic.mean,
                self.stat_a.d_statistic.mean,
            ]
        )
        regression_coefs_covariance = (
            CreateStrataResult.compute_regression_coefs_covariance(
                self.len_alpha, self.n, self.n_a, self.n_b, self.lambda_a, self.lambda_b
            )
        )
        mean = self.mean(self.contrast_matrix, regression_coefs)
        covariance = CreateStrataResult.covariance_unadjusted(
            self.contrast_matrix, regression_coefs_covariance
        )
        return self.get_result_object(self.n, mean, covariance)


# Regression version of Algorithm 1 for ratio metrics
class CreateStrataResultRegressionAdjustedRatio(CreateStrataResultBase):
    def __init__(
        self,
        stat_a: RegressionAdjustedRatioStatistic,
        stat_b: RegressionAdjustedRatioStatistic,
    ):
        self.stat_a = stat_a
        self.stat_b = stat_b

    @property
    def len_alpha(self) -> int:
        return 4

    @property
    def len_gamma(self) -> int:
        return 8

    @property
    def xtx(self) -> np.ndarray:
        xtx = np.zeros((4, 4))
        xtx[0, 0] = self.n_a + self.n_b
        xtx[1, 1] = self.n_b
        xtx[2, 2] = (
            self.stat_a.m_statistic_pre.sum_squares
            + self.stat_b.m_statistic_pre.sum_squares
        )
        xtx[3, 3] = (
            self.stat_a.d_statistic_pre.sum_squares
            + self.stat_b.d_statistic_pre.sum_squares
        )
        xtx[0, 1] = xtx[1, 0] = xtx[1, 1]
        xtx[0, 2] = xtx[2, 0] = (
            self.stat_a.m_statistic_pre.sum + self.stat_b.m_statistic_pre.sum
        )
        xtx[0, 3] = xtx[3, 0] = (
            self.stat_a.d_statistic_pre.sum + self.stat_b.d_statistic_pre.sum
        )
        xtx[1, 2] = xtx[2, 1] = self.stat_b.m_statistic_pre.sum
        xtx[1, 3] = xtx[3, 1] = self.stat_b.d_statistic_pre.sum
        xtx[2, 3] = xtx[3, 2] = (
            self.stat_a.m_pre_d_pre_sum_of_products
            + self.stat_b.m_pre_d_pre_sum_of_products
        )
        return xtx

    @property
    def xty_numerator(self) -> np.ndarray:
        xty = np.zeros((4, 1))
        xty[0] = self.stat_a.m_statistic_post.sum + self.stat_b.m_statistic_post.sum
        xty[1] = self.stat_b.m_statistic_post.sum
        xty[2] = (
            self.stat_a.m_post_m_pre_sum_of_products
            + self.stat_b.m_post_m_pre_sum_of_products
        )
        xty[3] = (
            self.stat_a.m_post_d_pre_sum_of_products
            + self.stat_b.m_post_d_pre_sum_of_products
        )
        return xty

    @property
    def xty_denominator(self) -> np.ndarray:
        xty = np.zeros((4, 1))
        xty[0] = self.stat_a.d_statistic_post.sum + self.stat_b.d_statistic_post.sum
        xty[1] = self.stat_b.d_statistic_post.sum
        xty[2] = (
            self.stat_a.m_pre_d_post_sum_of_products
            + self.stat_b.m_pre_d_post_sum_of_products
        )
        xty[3] = (
            self.stat_a.d_post_d_pre_sum_of_products
            + self.stat_b.d_post_d_pre_sum_of_products
        )
        return xty

    @staticmethod
    def compute_sigma(
        stat_a: RegressionAdjustedRatioStatistic,
        stat_b: RegressionAdjustedRatioStatistic,
        xty_numerator: np.ndarray,
        xty_denominator: np.ndarray,
        xtx: np.ndarray,
        xtx_inv: np.ndarray,
        n: int,
    ) -> np.ndarray:
        n = stat_a.n + stat_b.n
        gammahat_numerator = xtx_inv.dot(xty_numerator)
        gammahat_denominator = xtx_inv.dot(xty_denominator)
        resids_part_1 = (
            stat_a.m_statistic_post.sum_squares + stat_b.m_statistic_post.sum_squares
        )
        resids_part_2 = -xty_numerator.T.dot(xtx_inv).dot(xty_numerator)
        sigma_1_1 = (resids_part_1 + resids_part_2) / (n - 6)

        resids_part_1 = (
            stat_a.d_statistic_post.sum_squares + stat_b.d_statistic_post.sum_squares
        )
        resids_part_2 = -xty_denominator.T.dot(xtx_inv).dot(xty_denominator)
        sigma_2_2 = (resids_part_1 + resids_part_2) / (n - 6)
        resids_part_1 = (
            stat_a.m_post_d_post_sum_of_products + stat_b.m_post_d_post_sum_of_products
        )
        resids_part_2 = -xty_numerator.T.dot(gammahat_denominator)
        resids_part_3 = -xty_denominator.T.dot(gammahat_numerator)
        resids_part_4 = gammahat_numerator.T.dot(xtx).dot(gammahat_denominator)
        sigma_1_2 = (resids_part_1 + resids_part_2 + resids_part_3 + resids_part_4) / (
            n - 6
        )
        return np.array([[sigma_1_1, sigma_1_2], [sigma_1_2, sigma_2_2]]).reshape(2, 2)

    @property
    def baseline_mean_numerator(self) -> float:
        m_statistic_pre = self.stat_a.m_statistic_pre + self.stat_b.m_statistic_pre
        return m_statistic_pre.mean

    @property
    def baseline_mean_denominator(self) -> float:
        d_statistic_pre = self.stat_a.d_statistic_pre + self.stat_b.d_statistic_pre
        return d_statistic_pre.mean

    @property
    def baseline_variance_numerator(self) -> float:
        m_statistic_pre = self.stat_a.m_statistic_pre + self.stat_b.m_statistic_pre
        return m_statistic_pre.variance

    @property
    def baseline_variance_denominator(self) -> float:
        d_statistic_pre = self.stat_a.d_statistic_pre + self.stat_b.d_statistic_pre
        return d_statistic_pre.variance

    @property
    def baseline_covariance(self) -> float:
        stat_combined = self.stat_a + self.stat_b
        return stat_combined.cov_m_pre_d_pre

    @property
    def contrast_matrix(self) -> np.ndarray:
        m = np.zeros((4, 8))
        m[0, :] = [
            1,
            0,
            self.baseline_mean_numerator,
            self.baseline_mean_denominator,
            0,
            0,
            0,
            0,
        ]
        m[1, :] = [0, 1, 0, 0, 0, 0, 0, 0]
        m[2, :] = [
            0,
            0,
            0,
            0,
            1,
            0,
            self.baseline_mean_numerator,
            self.baseline_mean_denominator,
        ]
        m[3, :] = [0, 0, 0, 0, 0, 1, 0, 0]
        return m

    def contrast_matrix_covariance(self, i: int, j: int) -> np.ndarray:
        v = np.zeros((self.len_gamma, self.len_gamma))
        if i == 0 and j == 0:
            v[2, 2] = self.baseline_variance_numerator / self.n
            v[3, 3] = self.baseline_variance_denominator / self.n
            v[2, 3] = v[3, 2] = self.baseline_covariance / self.n

        if i == 2 and j == 2:
            v[6, 6] = self.baseline_variance_numerator / self.n
            v[7, 7] = self.baseline_variance_denominator / self.n
            v[6, 7] = v[7, 6] = self.baseline_covariance / self.n

        if i == 0 and j == 2:
            v[2, 6] = self.baseline_variance_numerator / self.n
            v[3, 7] = self.baseline_variance_denominator / self.n
            v[2, 7] = v[3, 6] = self.baseline_covariance / self.n

        if i == 2 and j == 0:
            v[6, 2] = self.baseline_variance_numerator / self.n
            v[7, 3] = self.baseline_variance_denominator / self.n
            v[7, 2] = v[6, 3] = self.baseline_covariance / self.n

        return v

    def _baseline_covariance_zero(self) -> bool:
        m_check = (
            self.stat_a.m_statistic_pre.variance <= 0
            or self.stat_b.m_statistic_pre.variance <= 0
        )
        d_check = (
            self.stat_a.d_statistic_pre.variance <= 0
            or self.stat_b.d_statistic_pre.variance <= 0
        )
        return m_check or d_check

    def contrast_matrix_second_moment(self, i: int, j: int) -> np.ndarray:
        m_i = CreateStrataResultRegressionAdjusted.contrast_matrix_estimated_mean(
            self.contrast_matrix, i
        )
        m_j = CreateStrataResultRegressionAdjusted.contrast_matrix_estimated_mean(
            self.contrast_matrix, j
        )
        return self.contrast_matrix_covariance(i, j) + m_i.dot(m_j.T)

    def covariance(
        self, regression_coefs: np.ndarray, coef_covariance: np.ndarray
    ) -> np.ndarray:
        v_alpha = np.zeros((self.len_alpha, self.len_alpha))
        for i in range(self.len_alpha):
            for j in range(i + 1):
                sum_1 = sum(
                    np.diag(
                        coef_covariance.dot(self.contrast_matrix_second_moment(i, j))
                    )
                )
                sum_2 = sum(
                    np.diag(
                        regression_coefs.dot(regression_coefs.T).dot(
                            self.contrast_matrix_covariance(i, j)
                        )
                    )
                )
                v_alpha[i, j] = sum_1 + sum_2
                v_alpha[j, i] = v_alpha[i, j]
        return float(self.n) * v_alpha

    def compute_result(self) -> StrataResultRatio:
        if self._baseline_covariance_zero():
            stat_a = RatioStatistic(
                n=self.stat_a.n,
                m_statistic=self.stat_a.m_statistic_post,
                d_statistic=self.stat_a.d_statistic_post,
                m_d_sum_of_products=self.stat_a.m_post_d_post_sum_of_products,
            )
            stat_b = RatioStatistic(
                n=self.stat_b.n,
                m_statistic=self.stat_b.m_statistic_post,
                d_statistic=self.stat_b.d_statistic_post,
                m_d_sum_of_products=self.stat_b.m_post_d_post_sum_of_products,
            )
            return CreateStrataResultRatio(stat_a, stat_b).compute_result()
        else:
            if self._has_zero_variance():
                return CreateStrataResultRatio._default_output(
                    error_message=ZERO_NEGATIVE_VARIANCE_MESSAGE
                )

            xtx_inv_result = invert_symmetric_matrix(self.xtx)
            if xtx_inv_result.success and xtx_inv_result.inverse is not None:
                xtx_inv = xtx_inv_result.inverse
            else:
                return CreateStrataResultRatio._default_output(
                    error_message=xtx_inv_result.error
                )
            gammahat_numerator = xtx_inv.dot(self.xty_numerator)
            gammahat_denominator = xtx_inv.dot(self.xty_denominator)
            regression_coefs = np.concatenate(
                (gammahat_numerator, gammahat_denominator), axis=0
            )
            sigma = self.compute_sigma(
                self.stat_a,
                self.stat_b,
                self.xty_numerator,
                self.xty_denominator,
                self.xtx,
                xtx_inv,
                self.n,
            )
            coef_covariance = (
                CreateStrataResultRegressionAdjusted.create_coef_covariance(
                    sigma, xtx_inv
                )
            )
            mean = self.mean(self.contrast_matrix, regression_coefs)
            covariance = self.covariance(regression_coefs, coef_covariance)
            return CreateStrataResultRatio.get_result_object(self.n, mean, covariance)


# Algorithm 4
class PostStratificationSummary:
    def __init__(
        self,
        strata_results: List[StrataResultCount],
        nu_hat: Optional[np.ndarray] = None,
        relative: bool = True,
    ):
        self.strata_results = strata_results
        self.nu_hat = (
            nu_hat
            if nu_hat is not None
            else np.array([stat.n for stat in self.strata_results])
            / np.sum([stat.n for stat in self.strata_results])
        )
        self.relative = relative

    @cached_property
    def n(self) -> np.ndarray:
        return np.array([stat.n for stat in self.strata_results])

    @cached_property
    def n_total(self) -> int:
        return int(np.sum(self.n).item())

    @property
    def len_alpha(self) -> int:
        return 2

    @property
    def num_cells(self) -> int:
        return len(self.strata_results)

    @cached_property
    def alpha_matrix(self) -> np.ndarray:
        alpha_matrix = np.zeros((self.len_alpha, self.num_cells))
        for i, stat in enumerate(self.strata_results):
            alpha_matrix[:, i] = [stat.control_mean, stat.effect]
        return alpha_matrix

    @cached_property
    def mean(self) -> np.ndarray:
        return self.alpha_matrix.dot(self.nu_hat)

    @staticmethod
    def cell_covariance_count(stat: StrataResultCount) -> np.ndarray:
        return np.array(
            [
                [stat.control_mean_cov, stat.effect_control_mean_cov],
                [stat.effect_control_mean_cov, stat.effect_cov],
            ]
        )

    @staticmethod
    def covariance_of_multinomial_weighted_means(
        n_total: int, alpha_mean: np.ndarray, alpha_cov: np.ndarray, nu: np.ndarray
    ) -> np.ndarray:
        """
        Calculate the covariance matrix of the weighted means of the alpha vectors.
        Let n ~ Multi(nu, n_total), where nu is a vector on the unit simplex and n_total is the total number of samples.
        Let alpha[k] | n[k] ~ N((alpha_mean[k], alpha_cov[k] / n[k]).
        Args:
            n_total: The total number of samples.
            alpha_mean: len(alpha) x K matrix of the mean of the alpha vectors.
            alpha_cov: The K x len(alpha) x len(alpha) array of the covariance matrices of the alpha vectors.
            nu: The vector of proportions.
        Returns:
            The covariance matrix of the weighted means of the alpha vectors.
        """
        nu_cov = multinomial_covariance(nu) / n_total
        len_alpha = alpha_mean.shape[0]
        num_cells = alpha_mean.shape[1]
        covariance_part_1 = alpha_mean.dot(nu_cov).dot(alpha_mean.T)
        covariance_part_2 = np.zeros((len_alpha, len_alpha))
        for cell in range(num_cells):
            covariance_part_2 += nu[cell] * alpha_cov[cell, :, :] / n_total
        return covariance_part_1 + covariance_part_2

    @cached_property
    def covariance(self) -> np.ndarray:
        alpha_cov = np.empty((self.num_cells, self.len_alpha, self.len_alpha))
        for cell in range(self.num_cells):
            alpha_cov[cell, :, :] = self.cell_covariance_count(
                self.strata_results[cell]
            )
        return self.covariance_of_multinomial_weighted_means(
            self.n_total, self.alpha_matrix, alpha_cov, self.nu_hat
        )

    @cached_property
    def nabla(self) -> np.ndarray:
        if self.relative:
            if self.mean[0] == 0:
                return np.zeros((self.len_alpha,))
            else:
                return np.array([-self.mean[1] / self.mean[0] ** 2, 1 / self.mean[0]])
        else:
            return np.array([0, 1])

    @cached_property
    def point_estimate(self) -> float:
        if self.relative:
            if self.mean[0] == 0:
                return 0
            else:
                return self.mean[1] / abs(self.mean[0])
        else:
            return self.mean[1]

    @cached_property
    def estimated_variance(self) -> float:
        return float(self.nabla.T.dot(self.covariance).dot(self.nabla))

    @cached_property
    def unadjusted_baseline_mean(self) -> float:
        return self.mean[0]

    def _default_output(
        self,
        error_message: Optional[str] = None,
    ) -> EffectMomentsResult:
        """Return uninformative output when AB test analysis can't be performed
        adequately
        """
        return EffectMomentsResult(
            point_estimate=0,
            standard_error=0,
            pairwise_sample_size=0,
            error_message=error_message,
            post_stratification_applied=True,
        )

    def _has_zero_variance(self) -> bool:
        """Check if any variance is 0 or negative"""
        return self.estimated_variance <= 0

    def compute_result(self) -> EffectMomentsResult:
        if self._has_zero_variance():
            return self._default_output(error_message=ZERO_NEGATIVE_VARIANCE_MESSAGE)
        if self.unadjusted_baseline_mean == 0:
            return self._default_output(error_message=BASELINE_VARIATION_ZERO_MESSAGE)
        return EffectMomentsResult(
            point_estimate=self.point_estimate,
            standard_error=np.sqrt(self.estimated_variance),
            pairwise_sample_size=self.n_total,
            error_message=None,
            post_stratification_applied=True,
        )


# Algorithm 3
class PostStratificationSummaryRatio(PostStratificationSummary):
    def __init__(
        self,
        strata_results: List[StrataResultRatio],
        nu_hat: Optional[np.ndarray] = None,
        relative: bool = True,
    ):
        self.strata_results = strata_results
        self.nu_hat = (
            nu_hat
            if nu_hat is not None
            else np.array([stat.n for stat in self.strata_results])
            / np.sum([stat.n for stat in self.strata_results])
        )
        self.relative = relative

    @property
    def len_alpha(self) -> int:
        return 4

    @staticmethod
    def cell_covariance_ratio(stat: StrataResultRatio) -> np.ndarray:
        return switchback_ratio_covariance_matrix(
            numerator_control_mean_cov=stat.numerator_control_mean_cov,
            numerator_effect_cov=stat.numerator_effect_cov,
            denominator_control_mean_cov=stat.denominator_control_mean_cov,
            denominator_effect_cov=stat.denominator_effect_cov,
            numerator_effect_numerator_control_mean_cov=stat.numerator_effect_numerator_control_mean_cov,
            numerator_control_mean_denominator_control_mean_cov=stat.numerator_control_mean_denominator_control_mean_cov,
            numerator_control_mean_denominator_effect_cov=stat.numerator_control_mean_denominator_effect_cov,
            numerator_effect_denominator_control_mean_cov=stat.numerator_effect_denominator_control_mean_cov,
            numerator_effect_denominator_effect_cov=stat.numerator_effect_denominator_effect_cov,
            denominator_effect_denominator_control_mean_cov=stat.denominator_effect_denominator_control_mean_cov,
        )

    @cached_property
    def v_full(self) -> np.ndarray:
        v_full = np.empty((self.num_cells, self.len_alpha, self.len_alpha))
        for cell in range(self.num_cells):
            v = self.cell_covariance_ratio(self.strata_results[cell])
            v_full[cell] = v / self.nu_hat[cell]
        return v_full

    @cached_property
    def alpha_matrix(self) -> np.ndarray:
        alpha_matrix = np.zeros((self.len_alpha, self.num_cells))
        for i, stat in enumerate(self.strata_results):
            alpha_matrix[:, i] = [
                stat.numerator_control_mean,
                stat.numerator_effect,
                stat.denominator_control_mean,
                stat.denominator_effect,
            ]
        return alpha_matrix

    @cached_property
    def covariance(self) -> np.ndarray:
        alpha_cov = np.empty((self.num_cells, self.len_alpha, self.len_alpha))
        for cell in range(self.num_cells):
            alpha_cov[cell, :, :] = self.cell_covariance_ratio(
                self.strata_results[cell]
            )
        return self.covariance_of_multinomial_weighted_means(
            self.n_total, self.alpha_matrix, alpha_cov, self.nu_hat
        )

    @cached_property
    def nabla(self) -> np.ndarray:
        nabla = np.empty((self.len_alpha,))

        if self.relative:
            if self.mean[0] == 0:
                return np.zeros((self.len_alpha,))
            else:
                nabla[0] = (
                    self.mean[2] * self.point_estimate_rel_denominator
                    - (self.mean[2] + self.mean[3]) * self.point_estimate_rel_numerator
                ) / self.point_estimate_rel_denominator**2
                nabla[1] = self.mean[2] / self.point_estimate_rel_denominator
                nabla[2] = (
                    (self.mean[0] + self.mean[1]) * self.point_estimate_rel_denominator
                    - self.mean[0] * self.point_estimate_rel_numerator
                ) / self.point_estimate_rel_denominator**2
                nabla[3] = -self.point_estimate_rel_numerator / (
                    self.mean[0] * (self.mean[2] + self.mean[3]) ** 2
                )
        else:
            if self.mean[2] == 0 or self.mean[2] + self.mean[3] == 0:
                return np.zeros((self.len_alpha,))
            nabla[1] = 1 / (self.mean[2] + self.mean[3])
            nabla[0] = nabla[1] - 1 / self.mean[2]
            nabla[3] = -(self.mean[0] + self.mean[1]) / (
                (self.mean[2] + self.mean[3]) ** 2
            )
            nabla[2] = nabla[3] + self.mean[0] / self.mean[2] ** 2
        return nabla

    @cached_property
    def point_estimate_rel_numerator(self) -> float:
        return self.mean[2] * (self.mean[0] + self.mean[1])

    @cached_property
    def point_estimate_rel_denominator(self) -> float:
        return self.mean[0] * (self.mean[2] + self.mean[3])

    @cached_property
    def point_estimate(self) -> float:
        if self.relative:
            if self.point_estimate_rel_denominator == 0:
                return 0
            else:
                relative_estimate = (
                    self.point_estimate_rel_numerator
                    / self.point_estimate_rel_denominator
                    - 1
                )
                return relative_estimate * np.sign(self.unadjusted_baseline_mean)
        else:
            mn_trt_num = self.mean[0] + self.mean[1]
            mn_trt_den = self.mean[2] + self.mean[3]
            mn_ctrl_num = self.mean[0]
            mn_ctrl_den = self.mean[2]
            if mn_trt_den == 0 or mn_ctrl_den == 0:
                return 0
            else:
                return mn_trt_num / mn_trt_den - mn_ctrl_num / mn_ctrl_den

    @cached_property
    def unadjusted_baseline_mean(self) -> float:
        if self.mean[2] == 0:
            return 0
        else:
            return self.mean[0] / self.mean[2]

    @cached_property
    def covariance_part_2(self) -> np.ndarray:
        covariance_2 = np.zeros((self.len_alpha, self.len_alpha))
        for cell in range(self.num_cells):
            covariance_2 += self.cell_covariance_ratio(self.strata_results[cell]) / (
                self.n_total * self.nu_hat[cell]
            )
        return covariance_2


def simplify_stats_if_baseline_variance_zero(
    stats_init: List[Tuple[SummableStatistic, SummableStatistic]]
) -> List[Tuple[SummableStatistic, SummableStatistic]]:
    stat_a, stat_b = sum_stats(list(stats_init))
    if isinstance(stat_a, RegressionAdjustedStatistic) and isinstance(
        stat_b, RegressionAdjustedStatistic
    ):
        if stat_a.pre_statistic.variance <= 0 or stat_b.pre_statistic.variance <= 0:
            stat_a = stat_a.post_statistic
            stat_b = stat_b.post_statistic
            fallback_reg_stats = []
            for stat_a, stat_b in stats_init:
                if isinstance(stat_a, RegressionAdjustedStatistic) and isinstance(
                    stat_b, RegressionAdjustedStatistic
                ):
                    fallback_reg_stats.append(
                        (stat_a.post_statistic, stat_b.post_statistic)
                    )
                else:
                    raise ValueError(
                        "A summed RegressionAdjustedStatistic must come from RegressionAdjustedStatistic instances."
                    )
            return fallback_reg_stats
    if isinstance(stat_a, RegressionAdjustedRatioStatistic) and isinstance(
        stat_b, RegressionAdjustedRatioStatistic
    ):
        if (
            stat_a.m_statistic_pre.variance <= 0
            or stat_b.m_statistic_pre.variance <= 0
            or stat_a.d_statistic_pre.variance <= 0
            or stat_b.d_statistic_pre.variance <= 0
        ):
            stat_a = stat_a.m_statistic_post
            stat_b = stat_b.m_statistic_post
            fallback_reg_stats = []
            for stat_a, stat_b in stats_init:
                if isinstance(stat_a, RegressionAdjustedRatioStatistic) and isinstance(
                    stat_b, RegressionAdjustedRatioStatistic
                ):
                    stat_a_unadjusted = RatioStatistic(
                        n=stat_a.n,
                        m_statistic=stat_a.m_statistic_post,
                        d_statistic=stat_a.d_statistic_post,
                        m_d_sum_of_products=stat_a.m_post_d_post_sum_of_products,
                    )
                    stat_b_unadjusted = RatioStatistic(
                        n=stat_b.n,
                        m_statistic=stat_b.m_statistic_post,
                        d_statistic=stat_b.d_statistic_post,
                        m_d_sum_of_products=stat_b.m_post_d_post_sum_of_products,
                    )
                    fallback_reg_stats.append((stat_a_unadjusted, stat_b_unadjusted))
                else:
                    raise ValueError(
                        "A summed RegressionAdjustedRatioStatistic must come from RegressionAdjustedRatioStatistic instances."
                    )
            return fallback_reg_stats
    return stats_init


class EffectMomentsPostStratification:
    def __init__(
        self,
        stats: List[Tuple[SummableStatistic, SummableStatistic]],
        config: EffectMomentsConfig = EffectMomentsConfig(),
    ):
        self.stats = simplify_stats_if_baseline_variance_zero(stats)
        self.relative = config.difference_type == "relative"

    def _default_output(
        self, error_message: Optional[str] = None
    ) -> EffectMomentsResult:
        """Return uninformative output when AB test analysis can't be performed adequately"""
        return EffectMomentsResult(
            point_estimate=0,
            standard_error=0,
            pairwise_sample_size=0,
            error_message=error_message,
            post_stratification_applied=True,
        )

    @staticmethod
    def _has_zero_variance(stat_a: TestStatistic, stat_b: TestStatistic) -> bool:
        """Check if any variance is 0 or negative"""
        return stat_a._has_zero_variance or stat_b._has_zero_variance

    @staticmethod
    def is_cell_viable(stat_a: TestStatistic, stat_b: TestStatistic) -> bool:
        if EffectMomentsPostStratification._has_zero_variance(stat_a, stat_b):
            return False
        # need 7 units per cell to run CUPED post-stratification on ratio metrics
        if isinstance(stat_a, RegressionAdjustedRatioStatistic) or isinstance(
            stat_b, RegressionAdjustedRatioStatistic
        ):
            if (stat_a.n + stat_b.n) <= 6:
                return False
        return True

    # Combine cells for analysis if there are any cells with data but without enough
    # data to properly run a cell-level test
    @staticmethod
    def combine_cells_for_analysis(
        stats: List[Tuple[SummableStatistic, SummableStatistic]]
    ) -> List[Tuple[SummableStatistic, SummableStatistic]]:
        # Sort cells from largest to smallest by number of users
        sorted_cells = sorted(stats, key=lambda x: x[0].n + x[1].n, reverse=True)
        cells_for_analysis = [sorted_cells[0]]
        for i in range(1, len(sorted_cells)):
            if EffectMomentsPostStratification.is_cell_viable(
                sorted_cells[i][0], sorted_cells[i][1]
            ):
                cells_for_analysis.append(sorted_cells[i])
            else:
                # Combine cells that cannot compute stats independently with the largest cell
                cells_for_analysis[0] = (
                    cells_for_analysis[0][0] + sorted_cells[i][0],
                    cells_for_analysis[0][1] + sorted_cells[i][1],
                )
        return cells_for_analysis

    def compute_result(self) -> EffectMomentsResult:
        stat_a, stat_b = sum_stats(list(self.stats))
        if EffectMomentsPostStratification._has_zero_variance(stat_a, stat_b):
            return self._default_output(ZERO_NEGATIVE_VARIANCE_MESSAGE)
        if stat_a.mean == 0:
            return self._default_output(BASELINE_VARIATION_ZERO_MESSAGE)
        if stat_a.unadjusted_mean == 0:
            return self._default_output(BASELINE_VARIATION_ZERO_MESSAGE)

        # if any cells have 0 users in a variation, add that cell to the cell with the largest number of users
        cells_for_analysis = EffectMomentsPostStratification.combine_cells_for_analysis(
            self.stats
        )
        # if there is only one strata cell, run the regular effect moments test
        if len(cells_for_analysis) == 1:
            self.stat_a, self.stat_b = create_theta_adjusted_statistics(
                cells_for_analysis[0][0], cells_for_analysis[0][1]
            )
            return EffectMoments(
                [(self.stat_a, self.stat_b)],
                EffectMomentsConfig(
                    difference_type="relative" if self.relative else "absolute"
                ),
            ).compute_result()
        strata_results = []
        for cell in cells_for_analysis:
            cell_result = self.compute_strata_result(cell)
            if cell_result.error_message is not None:
                return self._default_output(cell_result.error_message)
            strata_results.append(cell_result)
        if isinstance(strata_results[0], StrataResultRatio):
            return PostStratificationSummaryRatio(
                strata_results, nu_hat=None, relative=self.relative
            ).compute_result()
        else:
            return PostStratificationSummary(
                strata_results, nu_hat=None, relative=self.relative
            ).compute_result()

    def compute_strata_result(
        self, stat_pair: Tuple[TestStatistic, TestStatistic]
    ) -> Union[StrataResultCount, StrataResultRatio]:
        if (
            isinstance(stat_pair[0], ProportionStatistic)
            or isinstance(stat_pair[0], SampleMeanStatistic)
        ) and (
            isinstance(stat_pair[1], ProportionStatistic)
            or isinstance(stat_pair[1], SampleMeanStatistic)
        ):
            return CreateStrataResult(stat_pair[0], stat_pair[1]).compute_result()
        elif isinstance(stat_pair[0], RegressionAdjustedStatistic) and isinstance(
            stat_pair[1], RegressionAdjustedStatistic
        ):
            return CreateStrataResultRegressionAdjusted(
                stat_pair[0], stat_pair[1]
            ).compute_result()
        elif isinstance(stat_pair[0], RatioStatistic) and isinstance(
            stat_pair[1], RatioStatistic
        ):
            return CreateStrataResultRatio(stat_pair[0], stat_pair[1]).compute_result()
        elif isinstance(stat_pair[0], RegressionAdjustedRatioStatistic) and isinstance(
            stat_pair[1], RegressionAdjustedRatioStatistic
        ):
            return CreateStrataResultRegressionAdjustedRatio(
                stat_pair[0], stat_pair[1]
            ).compute_result()
        else:
            raise ValueError("Invalid statistic pair")
