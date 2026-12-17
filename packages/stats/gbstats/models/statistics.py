from abc import ABC, abstractmethod
from dataclasses import replace
from typing import Optional, Sequence, Union, List, Tuple

import numpy as np
import scipy.stats
from pydantic.dataclasses import dataclass
from gbstats.utils import variance_of_ratios

RELATIVE_VARIANCE_ZERO_TOL = float(np.sqrt(np.finfo(np.float64).eps))


@dataclass(frozen=True)
class Statistic(ABC):
    n: int

    @property
    @abstractmethod
    def variance(self) -> float:
        pass

    @property
    def stddev(self):
        return 0 if self.variance <= 0 else np.sqrt(self.variance)

    @property
    @abstractmethod
    def mean(self) -> float:
        pass

    @property
    def unadjusted_mean(self) -> float:
        """
        Return the mean that has no regression adjustments.
        Must be over-ridden if regular `mean` function is adjusted,
        as it is for RegressionAdjustedStatistic
        """
        return self.mean

    @property
    def _has_zero_variance(self) -> bool:
        return self.variance <= 0.0


@dataclass(frozen=True)
class SampleMeanStatistic(Statistic):
    sum: float
    sum_squares: float

    @property
    def variance(self):
        if self.n <= 1:
            return 0
        return (self.sum_squares - pow(self.sum, 2) / self.n) / (self.n - 1)

    @property
    def mean(self):
        if self.n == 0:
            return 0
        return self.sum / self.n

    def __add__(self, other):
        if not isinstance(other, Union[ProportionStatistic, SampleMeanStatistic]):
            raise TypeError(
                "Can add only another ProportionStatistic or SampleMeanStatistic instance"
            )
        return SampleMeanStatistic(
            n=self.n + other.n,
            sum=self.sum + other.sum,
            sum_squares=self.sum_squares + other.sum_squares,
        )


@dataclass(frozen=True)
class ProportionStatistic(Statistic):
    sum: float

    @property
    def sum_squares(self) -> float:
        return self.sum

    @property
    def variance(self):
        return self.mean * (1 - self.mean)

    @property
    def mean(self):
        if self.n == 0:
            return 0
        return self.sum / self.n

    def __add__(self, other):
        if not isinstance(other, Union[ProportionStatistic, SampleMeanStatistic]):
            raise TypeError(
                "Can add only another ProportionStatistic or SampleMeanStatistic instance"
            )

        return SampleMeanStatistic(
            n=self.n + other.n,
            sum=self.sum + other.sum,
            sum_squares=self.sum_squares + other.sum_squares,
        )


@dataclass(frozen=True)
class RatioStatistic(Statistic):
    m_statistic: Union[SampleMeanStatistic, ProportionStatistic]
    d_statistic: Union[SampleMeanStatistic, ProportionStatistic]
    m_d_sum_of_products: float

    @property
    def mean(self):
        if self.d_statistic.sum == 0:
            return 0
        return self.m_statistic.sum / self.d_statistic.sum

    @property
    def sum(self):
        raise NotImplementedError(
            "RatioStatistic does not have a unique `sum` property"
        )

    @property
    def variance(self):
        if self.d_statistic.mean == 0 or self.n <= 1:
            return 0
        return variance_of_ratios(
            self.m_statistic.mean,
            self.m_statistic.variance,
            self.d_statistic.mean,
            self.d_statistic.variance,
            self.covariance,
        )

    @property
    def covariance(self):
        return compute_covariance(
            n=self.n,
            stat_a=self.m_statistic,
            stat_b=self.d_statistic,
            sum_of_products=self.m_d_sum_of_products,
        )

    def __add__(self, other):
        if not isinstance(other, RatioStatistic):
            raise TypeError("Can add only another RatioStatistic instance")
        return RatioStatistic(
            n=self.n + other.n,
            m_statistic=self.m_statistic + other.m_statistic,
            d_statistic=self.d_statistic + other.d_statistic,
            m_d_sum_of_products=self.m_d_sum_of_products + other.m_d_sum_of_products,
        )


@dataclass(frozen=True)
class RegressionAdjustedStatistic(Statistic):
    post_statistic: Union[SampleMeanStatistic, ProportionStatistic]
    pre_statistic: Union[SampleMeanStatistic, ProportionStatistic]
    post_pre_sum_of_products: float
    theta: Optional[float]

    def __post_init__(self) -> None:
        if not isinstance(self.post_statistic, type(self.pre_statistic)):
            raise TypeError("post_statistic and pre_statistic must be of the same type")

    def __add__(self, other):
        if not isinstance(other, RegressionAdjustedStatistic):
            raise TypeError("Can add only another RegressionAdjustedStatistic instance")
        return RegressionAdjustedStatistic(
            n=self.n + other.n,
            post_statistic=self.post_statistic + other.post_statistic,
            pre_statistic=self.pre_statistic + other.pre_statistic,
            post_pre_sum_of_products=self.post_pre_sum_of_products
            + other.post_pre_sum_of_products,
            theta=None,
        )

    @property
    def mean(self) -> float:
        theta = self.theta if self.theta else 0
        return self.post_statistic.mean - theta * self.pre_statistic.mean

    @property
    def sum(self) -> None:
        raise NotImplementedError(
            "Regression Adjusted Statistic does not have a unique `sum` property"
        )

    @property
    def unadjusted_mean(self) -> float:
        return self.post_statistic.mean

    @property
    def unadjusted_variances(self) -> float:
        return self.post_statistic.variance

    @property
    def variance(self) -> float:
        if self.n <= 1:
            return 0
        theta = self.theta if self.theta else 0
        return (
            self.post_statistic.variance
            + pow(theta, 2) * self.pre_statistic.variance
            - 2 * theta * self.covariance
        )

    @property
    def covariance(self) -> float:
        return compute_covariance(
            n=self.n,
            stat_a=self.post_statistic,
            stat_b=self.pre_statistic,
            sum_of_products=self.post_pre_sum_of_products,
        )


def compute_covariance(
    n: int,
    stat_a: Union[SampleMeanStatistic, ProportionStatistic],
    stat_b: Union[SampleMeanStatistic, ProportionStatistic],
    sum_of_products: float,
) -> float:

    if n <= 1:
        return 0

    if isinstance(stat_a, ProportionStatistic) and isinstance(
        stat_b, ProportionStatistic
    ):
        return sum_of_products / n - stat_a.sum * stat_b.sum / n**2
    else:
        return (sum_of_products - stat_a.sum * stat_b.sum / n) / (n - 1)


def _variance_is_near_zero(
    stat: Union[SampleMeanStatistic, ProportionStatistic]
) -> bool:
    """Return True when ``stat``'s variance is zero or negligible relative to its
    own scale (mean of squares).

    An exact ``== 0`` check misses the common failure mode where catastrophic
    cancellation leaves a tiny positive roundoff value in the variance, which
    makes ``theta = cov / var`` blow up. See ``RELATIVE_VARIANCE_ZERO_TOL``.

    A negative mean of squares is unphysical (a genuine data problem rather than a
    near-zero variance), so we return False and let it flow to the downstream
    negative-variance handling instead of silently reverting.
    """
    if stat.n <= 1:
        return True
    mean_of_squares = stat.sum_squares / stat.n
    if mean_of_squares < 0:
        return False
    if mean_of_squares == 0:
        return True
    return stat.variance <= RELATIVE_VARIANCE_ZERO_TOL * mean_of_squares


def compute_theta(
    a: RegressionAdjustedStatistic, b: RegressionAdjustedStatistic
) -> float:
    n = a.n + b.n
    joint_post_statistic = create_joint_statistic(
        a=a.post_statistic, b=b.post_statistic, n=n
    )
    joint_pre_statistic = create_joint_statistic(
        a=a.pre_statistic, b=b.pre_statistic, n=n
    )
    if (
        _variance_is_near_zero(joint_pre_statistic)
        or joint_post_statistic.variance == 0
    ):
        return 0

    joint = RegressionAdjustedStatistic(
        n=n,
        post_statistic=joint_post_statistic,
        pre_statistic=joint_pre_statistic,
        post_pre_sum_of_products=a.post_pre_sum_of_products
        + b.post_pre_sum_of_products,
        theta=0,
    )
    return joint.covariance / joint.pre_statistic.variance


def create_joint_statistic(
    a: Union[ProportionStatistic, SampleMeanStatistic],
    b: Union[ProportionStatistic, SampleMeanStatistic],
    n: int,
) -> Union[ProportionStatistic, SampleMeanStatistic]:
    if isinstance(a, ProportionStatistic) and isinstance(b, ProportionStatistic):
        return ProportionStatistic(n=n, sum=a.sum + b.sum)
    elif isinstance(a, SampleMeanStatistic) and isinstance(b, SampleMeanStatistic):
        return SampleMeanStatistic(
            n=n, sum=a.sum + b.sum, sum_squares=a.sum_squares + b.sum_squares
        )
    raise ValueError(
        "Statistic types for a metric must not be different types across variations."
    )


@dataclass(frozen=True)
class RegressionAdjustedRatioStatistic(Statistic):
    m_statistic_post: Union[SampleMeanStatistic, ProportionStatistic]
    d_statistic_post: Union[SampleMeanStatistic, ProportionStatistic]
    m_statistic_pre: Union[SampleMeanStatistic, ProportionStatistic]
    d_statistic_pre: Union[SampleMeanStatistic, ProportionStatistic]
    m_post_m_pre_sum_of_products: float
    d_post_d_pre_sum_of_products: float
    m_pre_d_pre_sum_of_products: float
    m_post_d_post_sum_of_products: float
    m_post_d_pre_sum_of_products: float
    m_pre_d_post_sum_of_products: float
    theta: Optional[float]

    def __post_init__(self) -> None:
        if not isinstance(self.m_statistic_post, type(self.m_statistic_pre)):
            raise TypeError(
                "m_statistic_post and m_statistic_pre must be of the same type"
            )
        if not isinstance(self.d_statistic_post, type(self.d_statistic_pre)):
            raise TypeError(
                "d_statistic_post and d_statistic_pre must be of the same type"
            )

    def __add__(self, other):
        if not isinstance(other, RegressionAdjustedRatioStatistic):
            raise TypeError(
                "Can add only another RegressionAdjustedRatioStatistic instance"
            )
        return RegressionAdjustedRatioStatistic(
            n=self.n + other.n,
            m_statistic_post=self.m_statistic_post + other.m_statistic_post,
            d_statistic_post=self.d_statistic_post + other.d_statistic_post,
            m_statistic_pre=self.m_statistic_pre + other.m_statistic_pre,
            d_statistic_pre=self.d_statistic_pre + other.d_statistic_pre,
            m_post_m_pre_sum_of_products=self.m_post_m_pre_sum_of_products
            + other.m_post_m_pre_sum_of_products,
            d_post_d_pre_sum_of_products=self.d_post_d_pre_sum_of_products
            + other.d_post_d_pre_sum_of_products,
            m_pre_d_pre_sum_of_products=self.m_pre_d_pre_sum_of_products
            + other.m_pre_d_pre_sum_of_products,
            m_post_d_post_sum_of_products=self.m_post_d_post_sum_of_products
            + other.m_post_d_post_sum_of_products,
            m_post_d_pre_sum_of_products=self.m_post_d_pre_sum_of_products
            + other.m_post_d_pre_sum_of_products,
            m_pre_d_post_sum_of_products=self.m_pre_d_post_sum_of_products
            + other.m_pre_d_post_sum_of_products,
            theta=None,
        )

    @property
    def mean(self) -> float:
        if self.d_statistic_post.sum == 0 or self.d_statistic_pre.sum == 0:
            return 0
        theta = self.theta if self.theta else 0
        return self.mean_post - theta * self.mean_pre

    @property
    def mean_post(self) -> float:
        if self.d_statistic_post.sum == 0:
            return 0
        return self.m_statistic_post.sum / self.d_statistic_post.sum

    @property
    def mean_pre(self) -> float:
        if self.d_statistic_pre.sum == 0:
            return 0
        return self.m_statistic_pre.sum / self.d_statistic_pre.sum

    @property
    def unadjusted_mean(self) -> float:
        """
        Return the mean that has no regression adjustments.
        Must be over-ridden if regular `mean` function is adjusted,
        as it is for RegressionAdjustedStatistic
        """
        return self.mean_post

    @property
    def sum(self):
        raise NotImplementedError(
            "RatioStatistic does not have a unique `sum` property"
        )

    @property
    def variance(self) -> float:
        return self.nabla.T.dot(self.lambda_matrix).dot(self.nabla)

    @property
    def var_pre(self) -> float:
        return self.nabla[2:4].T.dot(self.lambda_matrix[2:4, 2:4]).dot(self.nabla[2:4])

    @property
    def covariance(self) -> float:
        return self.nabla[2:4].T.dot(self.lambda_matrix[2:4, 0:2]).dot(self.nabla[0:2])

    @property
    def cov_m_pre_d_pre(self) -> float:
        return compute_covariance(
            n=self.n,
            stat_a=self.m_statistic_pre,
            stat_b=self.d_statistic_pre,
            sum_of_products=self.m_pre_d_pre_sum_of_products,
        )

    @property
    def cov_m_post_d_post(self) -> float:
        return compute_covariance(
            n=self.n,
            stat_a=self.m_statistic_post,
            stat_b=self.d_statistic_post,
            sum_of_products=self.m_post_d_post_sum_of_products,
        )

    @property
    def cov_m_post_m_pre(self) -> float:
        return compute_covariance(
            n=self.n,
            stat_a=self.m_statistic_post,
            stat_b=self.m_statistic_pre,
            sum_of_products=self.m_post_m_pre_sum_of_products,
        )

    @property
    def cov_d_post_d_pre(self) -> float:
        return compute_covariance(
            n=self.n,
            stat_a=self.d_statistic_post,
            stat_b=self.d_statistic_pre,
            sum_of_products=self.d_post_d_pre_sum_of_products,
        )

    @property
    def cov_m_post_d_pre(self) -> float:
        return compute_covariance(
            n=self.n,
            stat_a=self.m_statistic_post,
            stat_b=self.d_statistic_pre,
            sum_of_products=self.m_post_d_pre_sum_of_products,
        )

    @property
    def cov_d_post_m_pre(self) -> float:
        return compute_covariance(
            n=self.n,
            stat_a=self.d_statistic_post,
            stat_b=self.m_statistic_pre,
            sum_of_products=self.m_pre_d_post_sum_of_products,
        )

    @property
    def betahat(self) -> np.ndarray:
        return np.array(
            [self.mean_m_post, self.mean_d_post, self.mean_m_pre, self.mean_d_pre]
        )

    @property
    def lambda_matrix(self) -> np.ndarray:
        return np.array(
            [
                [
                    self.var_m_post,
                    self.cov_m_post_d_post,
                    self.cov_m_post_m_pre,
                    self.cov_m_post_d_pre,
                ],
                [
                    self.cov_m_post_d_post,
                    self.var_d_post,
                    self.cov_d_post_m_pre,
                    self.cov_d_post_d_pre,
                ],
                [
                    self.cov_m_post_m_pre,
                    self.cov_d_post_m_pre,
                    self.var_m_pre,
                    self.cov_m_pre_d_pre,
                ],
                [
                    self.cov_m_post_d_pre,
                    self.cov_d_post_d_pre,
                    self.cov_m_pre_d_pre,
                    self.var_d_pre,
                ],
            ]
        )

    # vector of partial derivatives for the absolute case
    @property
    def nabla(self) -> np.ndarray:
        theta = self.theta if self.theta else 0
        if self.betahat[1] == 0 or self.betahat[3] == 0:
            return np.zeros((4,))
        return np.array(
            [
                1 / self.betahat[1],
                -self.betahat[0] / self.betahat[1] ** 2,
                -theta / self.betahat[3],
                theta * self.betahat[2] / self.betahat[3] ** 2,
            ]
        )

    @property
    def mean_m_post(self) -> float:
        return self.m_statistic_post.mean

    @property
    def mean_m_pre(self) -> float:
        return self.m_statistic_pre.mean

    @property
    def mean_d_post(self) -> float:
        return self.d_statistic_post.mean

    @property
    def mean_d_pre(self) -> float:
        return self.d_statistic_pre.mean

    @property
    def var_m_post(self) -> float:
        return self.m_statistic_post.variance

    @property
    def var_m_pre(self) -> float:
        return self.m_statistic_pre.variance

    @property
    def var_d_post(self) -> float:
        return self.d_statistic_post.variance

    @property
    def var_d_pre(self) -> float:
        return self.d_statistic_pre.variance


def compute_theta_regression_adjusted_ratio(
    a: RegressionAdjustedRatioStatistic, b: RegressionAdjustedRatioStatistic
) -> float:
    # set theta equal to 1, so the partial derivatives are unaffected by theta
    a_one = replace(a, theta=1)
    b_one = replace(b, theta=1)
    var_pre = a_one.var_pre + b_one.var_pre
    # Revert to unadjusted when the pooled pre-period variance is zero or
    # negligible relative to its scale. Unlike
    # _variance_is_near_zero (mean metrics), there is no single sum_squares to
    # reference here: a ratio's variance comes from the delta method
    # (nabla.T @ Lambda @ nabla), not a one-pass sum. We instead reconstruct the
    # pooled mean-of-squares of the pre-period ratio via the second-moment
    # identity E[X^2] = Var(X) + E[X]^2, summed over both arms.
    scale = var_pre + a_one.mean_pre**2 + b_one.mean_pre**2
    if scale <= 0 or var_pre <= RELATIVE_VARIANCE_ZERO_TOL * scale:
        return 0
    return -(a_one.covariance + b_one.covariance) / var_pre


@dataclass(frozen=True)
class QuantileStatistic(Statistic):
    n: int  # number of events here
    n_star: int  # sample size used when evaluating quantile_lower and quantile_upper
    nu: float  # quantile level of interest
    quantile_hat: float  # sample estimate
    quantile_lower: float
    quantile_upper: float

    @property
    def _has_zero_variance(self) -> bool:
        multiplier = scipy.stats.norm.ppf(1.0 - 0.5 * 0.05, loc=0, scale=1)
        quantile_above_one = self.n <= multiplier**2 * self.nu / (1.0 - self.nu)
        quantile_below_zero = self.n <= multiplier**2 * (1.0 - self.nu) / self.nu
        if quantile_above_one or quantile_below_zero:
            return True
        # Collapsed bounds (quantile_lower == quantile_upper) mean the sketch
        # or percentile grid could not resolve a CI at any n_star, so inference
        # must not proceed with a floored variance regardless of n.
        return self.variance_init <= 0.0

    @property
    def mean(self) -> float:
        return self.quantile_hat

    @property
    def unadjusted_mean(self) -> float:
        return self.mean

    @property
    def variance_init(self) -> float:
        if self.n <= 1:
            return 0
        num = self.quantile_upper - self.quantile_lower
        den = 2 * scipy.stats.norm.ppf(1.0 - 0.5 * 0.05, loc=0, scale=1)
        return float((self.n_star / self.n) * (self.n - 1) * (num / den) ** 2)

    @property
    def variance(self) -> float:
        if self.n < 100:
            return self.variance_init
        else:
            return max(self.variance_init, float(1e-5))


@dataclass(frozen=True)
class QuantileClusteredStatistic(QuantileStatistic):
    main_sum: float  # numerator sum
    main_sum_squares: float
    denominator_sum: float  # denominator sum
    denominator_sum_squares: float
    main_denominator_sum_product: float
    n_clusters: int

    @property
    def variance_init(self):
        if (
            self.n <= 1
            or self.nu == 0
            or self.n_clusters <= 1
            or self.denominator_sum <= 0
        ):
            return 0
        v_iid = super().variance_init
        v_nu_iid = self.nu * (1.0 - self.nu) / self.n
        v_nu_cluster = self.get_cluster_variance
        return v_iid * v_nu_cluster / v_nu_iid

    @property
    def get_cluster_variance(self):
        mu_s = self.main_sum / self.n_clusters
        mu_n = self.denominator_sum / self.n_clusters
        sigma_2_s = (
            (self.main_sum_squares / self.n_clusters - mu_s * mu_s)
            * (self.n_clusters)
            / (self.n_clusters - 1)
        )
        sigma_2_n = (
            (self.denominator_sum_squares / self.n_clusters - mu_n * mu_n)
            * (self.n_clusters)
            / (self.n_clusters - 1)
        )
        sigma_s_n = (
            (self.main_denominator_sum_product / self.n_clusters - mu_s * mu_n)
            * self.n_clusters
            / (self.n_clusters - 1)
        )
        num = sigma_2_s - 2 * mu_s * sigma_s_n / mu_n + mu_s**2 * sigma_2_n / mu_n**2
        den = self.n_clusters * mu_n**2
        return num / den


# The switchback SQL fixes control = variations[0], treatment = variations[1].
# _SWITCHBACK_REVERSE_BLOCK is the linear map that swaps the arms.
_SWITCHBACK_REVERSE_BLOCK = np.array([[1.0, 1.0], [0.0, -1.0]])


def reverse_switchback_covariance(cov: np.ndarray) -> np.ndarray:
    """Apply the baseline-reversal map to a (control_mean, effect) covariance.

    ``cov`` is a 2x2 block (mean metric) or a block-diagonal stack of such
    components, e.g. the 4x4 over (num_control, num_effect, den_control,
    den_effect) for a ratio metric. The reversal map is applied to each
    (control, effect) component independently.
    """
    size = cov.shape[0]
    if size % 2 != 0:
        raise ValueError(
            "Switchback covariance must pair each component as (control, effect)."
        )
    lmap = np.zeros((size, size))
    for start in range(0, size, 2):
        lmap[start : start + 2, start : start + 2] = _SWITCHBACK_REVERSE_BLOCK
    return lmap.dot(cov).dot(lmap.T)


def combine_independent_switchback_covariance(
    *,
    covariances: np.ndarray,
    weights: np.ndarray,
) -> np.ndarray:
    """Covariance of an n_users-weighted mean of independent switchback strata.
    Cov(mu_bar) = sum_k w_k^2 * Sigma_k.
    """
    w = np.asarray(weights, dtype=float)
    total = float(w.sum())
    if total <= 0:
        raise ValueError("Switchback stratum weights must sum to a positive value.")
    w_norm = w / total
    return np.tensordot(w_norm**2, np.asarray(covariances, dtype=float), axes=(0, 0))


def combine_switchback_n_periods(
    *, observations: Sequence[float], n_periods: Sequence[float]
) -> float:
    """Pool the valid-period count T across disjoint, concurrent strata so the
    observations-per-period identity is preserved:

        (sum_k n_k) / T_pooled == sum_k (n_k / T_k)

    i.e. the strata's per-period populations add. Returns T_pooled; falls back to
    the first positive T if no stratum carries usable (n, T).
    """
    pairs = [
        (float(n), float(t))
        for n, t in zip(observations, n_periods)
        if float(n) > 0 and float(t) > 0
    ]
    if not pairs:
        positive_t = [float(t) for t in n_periods if float(t) > 0]
        return positive_t[0] if positive_t else 0.0
    total_obs = sum(n for n, _ in pairs)
    obs_per_period = sum(n / t for n, t in pairs)
    return total_obs / obs_per_period


def switchback_scaling_observations(stat: Statistic) -> float:
    """(unit, period) rows that belong in the scaled-impact population."""
    scored = getattr(stat, "n_scored", None)
    if scored is None:
        return float(stat.n)
    return float(scored)


def combined_switchback_n_scored(stats: Sequence[Statistic]) -> Optional[int]:
    if all(getattr(stat, "n_scored", None) is None for stat in stats):
        return None
    return int(sum(switchback_scaling_observations(stat) for stat in stats))


@dataclass(frozen=True)
class SwitchbackMeanStatistic(Statistic):
    """Mean-type switchback estimator carried straight from SQL."""

    is_baseline: bool
    # `n` (inherited) is the number of (unit, period) observations in this arm,
    # including periods where only one arm was seen. `n_scored` is the same
    # count restricted to periods where both arms appear, and is what scaled
    # impact divides by `n_periods`.
    # `n_users` is the number of distinct clustering units.
    n_users: int
    n_periods: float
    control_mean: float
    treatment_mean: float
    effect: float
    control_mean_cov: float
    treatment_mean_cov: float
    effect_cov: float
    effect_control_mean_cov: float
    n_scored: Optional[int] = None

    @property
    def mean(self) -> float:
        return self.control_mean if self.is_baseline else self.treatment_mean

    @property
    def variance(self) -> float:
        return self.control_mean_cov if self.is_baseline else self.treatment_mean_cov

    def reversed(self) -> "SwitchbackMeanStatistic":
        """Swap the control/treatment orientation of the estimator."""
        # cov over (control_mean, effect): [[caa, cab], [cab, cbb]]
        cov = np.array(
            [
                [self.control_mean_cov, self.effect_control_mean_cov],
                [self.effect_control_mean_cov, self.effect_cov],
            ]
        )
        rev = reverse_switchback_covariance(cov)
        return replace(
            self,
            control_mean=self.treatment_mean,
            treatment_mean=self.control_mean,
            effect=-self.effect,
            control_mean_cov=float(rev[0, 0]),
            # The reversed treatment arm is the original control arm, so its
            # display variance is the original control_mean_cov.
            treatment_mean_cov=self.control_mean_cov,
            effect_cov=float(rev[1, 1]),
            effect_control_mean_cov=float(rev[0, 1]),
        )

    def __add__(self, other):
        if not isinstance(other, SwitchbackMeanStatistic):
            raise TypeError("Can add only another SwitchbackMeanStatistic instance")
        if self.is_baseline != other.is_baseline:
            raise ValueError(
                "Cannot add SwitchbackMeanStatistic instances with different is_baseline values"
            )

        users_array = np.array([self.n_users, other.n_users])

        means = np.array(
            [
                [self.control_mean, self.treatment_mean, self.effect],
                [other.control_mean, other.treatment_mean, other.effect],
            ]
        )

        covariances = np.array(
            [
                [
                    [s.control_mean_cov, 0.0, s.effect_control_mean_cov],
                    [0.0, s.treatment_mean_cov, 0.0],
                    [s.effect_control_mean_cov, 0.0, s.effect_cov],
                ]
                for s in (self, other)
            ]
        )

        joint_cov = combine_independent_switchback_covariance(
            covariances=covariances, weights=users_array
        )

        control_mean = float(np.average(means[:, 0], weights=users_array))
        treatment_mean = float(np.average(means[:, 1], weights=users_array))
        effect = float(np.average(means[:, 2], weights=users_array))
        control_mean_cov = float(joint_cov[0, 0])
        treatment_mean_cov = float(joint_cov[1, 1])
        effect_cov = float(joint_cov[2, 2])
        effect_control_mean_cov = float(joint_cov[0, 2])
        n_periods = combine_switchback_n_periods(
            observations=[
                switchback_scaling_observations(self),
                switchback_scaling_observations(other),
            ],
            n_periods=[self.n_periods, other.n_periods],
        )
        return SwitchbackMeanStatistic(
            is_baseline=self.is_baseline,
            n=self.n + other.n,
            n_users=self.n_users + other.n_users,
            n_periods=n_periods,
            n_scored=combined_switchback_n_scored([self, other]),
            control_mean=control_mean,
            treatment_mean=treatment_mean,
            effect=effect,
            control_mean_cov=control_mean_cov,
            treatment_mean_cov=treatment_mean_cov,
            effect_cov=effect_cov,
            effect_control_mean_cov=effect_control_mean_cov,
        )


def switchback_ratio_covariance_matrix(
    *,
    numerator_control_mean_cov: float,
    numerator_effect_cov: float,
    denominator_control_mean_cov: float,
    denominator_effect_cov: float,
    numerator_effect_numerator_control_mean_cov: float,
    numerator_control_mean_denominator_control_mean_cov: float,
    numerator_control_mean_denominator_effect_cov: float,
    numerator_effect_denominator_control_mean_cov: float,
    numerator_effect_denominator_effect_cov: float,
    denominator_effect_denominator_control_mean_cov: float,
) -> np.ndarray:
    """Assemble the symmetric 4x4 covariance of the switchback ratio estimator.
    The rows/columns are ordered
    ``(numerator_control_mean, numerator_effect, denominator_control_mean,
    denominator_effect)``.
    """
    return np.array(
        [
            [
                numerator_control_mean_cov,
                numerator_effect_numerator_control_mean_cov,
                numerator_control_mean_denominator_control_mean_cov,
                numerator_control_mean_denominator_effect_cov,
            ],
            [
                numerator_effect_numerator_control_mean_cov,
                numerator_effect_cov,
                numerator_effect_denominator_control_mean_cov,
                numerator_effect_denominator_effect_cov,
            ],
            [
                numerator_control_mean_denominator_control_mean_cov,
                numerator_effect_denominator_control_mean_cov,
                denominator_control_mean_cov,
                denominator_effect_denominator_control_mean_cov,
            ],
            [
                numerator_control_mean_denominator_effect_cov,
                numerator_effect_denominator_effect_cov,
                denominator_effect_denominator_control_mean_cov,
                denominator_effect_cov,
            ],
        ]
    )


@dataclass(frozen=True)
class SwitchbackRatioStatistic(Statistic):
    """Ratio-type switchback estimator carried straight from SQL."""

    is_baseline: bool
    # `n` (inherited) is the number of (unit, period) observations in this arm,
    # including periods where only one arm was seen. `n_scored` is the same
    # count restricted to periods where both arms appear (see
    # SwitchbackMeanStatistic).
    # `n_users` is the number of distinct clustering units.
    n_users: int
    # Number of valid switchback periods T (see SwitchbackMeanStatistic).
    n_periods: float
    numerator_control_mean: float
    numerator_treatment_mean: float
    numerator_effect: float  # numerator (treatment - control)
    denominator_control_mean: float
    denominator_treatment_mean: float
    denominator_effect: float  # denominator (treatment - control)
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
    n_scored: Optional[int] = None

    @property
    def mean(self) -> float:
        # Displayed arm ratio: numerator control / denominator control for the
        # baseline row, numerator treatment / denominator treatment otherwise.
        num = (
            self.numerator_control_mean
            if self.is_baseline
            else self.numerator_treatment_mean
        )
        den = (
            self.denominator_control_mean
            if self.is_baseline
            else self.denominator_treatment_mean
        )
        return 0.0 if den == 0 else num / den

    @property
    def variance(self) -> float:
        if self.is_baseline:
            num, den, var_num, var_den, cov_num_den = (
                self.numerator_control_mean,
                self.denominator_control_mean,
                self.numerator_control_mean_cov,
                self.denominator_control_mean_cov,
                self.numerator_control_mean_denominator_control_mean_cov,
            )
        else:
            num, den = self.numerator_treatment_mean, self.denominator_treatment_mean
            var_num = (
                self.numerator_control_mean_cov
                + self.numerator_effect_cov
                + 2 * self.numerator_effect_numerator_control_mean_cov
            )
            var_den = (
                self.denominator_control_mean_cov
                + self.denominator_effect_cov
                + 2 * self.denominator_effect_denominator_control_mean_cov
            )
            cov_num_den = (
                self.numerator_control_mean_denominator_control_mean_cov
                + self.numerator_control_mean_denominator_effect_cov
                + self.numerator_effect_denominator_control_mean_cov
                + self.numerator_effect_denominator_effect_cov
            )
        return variance_of_ratios(
            mean_m=num,
            var_m=var_num,
            mean_d=den,
            var_d=var_den,
            cov_m_d=cov_num_den,
        )

    def _covariance_matrix(self) -> np.ndarray:
        return switchback_ratio_covariance_matrix(
            numerator_control_mean_cov=self.numerator_control_mean_cov,
            numerator_effect_cov=self.numerator_effect_cov,
            denominator_control_mean_cov=self.denominator_control_mean_cov,
            denominator_effect_cov=self.denominator_effect_cov,
            numerator_effect_numerator_control_mean_cov=self.numerator_effect_numerator_control_mean_cov,
            numerator_control_mean_denominator_control_mean_cov=self.numerator_control_mean_denominator_control_mean_cov,
            numerator_control_mean_denominator_effect_cov=self.numerator_control_mean_denominator_effect_cov,
            numerator_effect_denominator_control_mean_cov=self.numerator_effect_denominator_control_mean_cov,
            numerator_effect_denominator_effect_cov=self.numerator_effect_denominator_effect_cov,
            denominator_effect_denominator_control_mean_cov=self.denominator_effect_denominator_control_mean_cov,
        )

    def reversed(self) -> "SwitchbackRatioStatistic":
        rev = reverse_switchback_covariance(self._covariance_matrix())
        return replace(
            self,
            numerator_control_mean=self.numerator_treatment_mean,
            numerator_treatment_mean=self.numerator_control_mean,
            numerator_effect=-self.numerator_effect,
            denominator_control_mean=self.denominator_treatment_mean,
            denominator_treatment_mean=self.denominator_control_mean,
            denominator_effect=-self.denominator_effect,
            numerator_control_mean_cov=float(rev[0, 0]),
            numerator_effect_cov=float(rev[1, 1]),
            denominator_control_mean_cov=float(rev[2, 2]),
            denominator_effect_cov=float(rev[3, 3]),
            numerator_effect_numerator_control_mean_cov=float(rev[0, 1]),
            numerator_control_mean_denominator_control_mean_cov=float(rev[0, 2]),
            numerator_control_mean_denominator_effect_cov=float(rev[0, 3]),
            numerator_effect_denominator_control_mean_cov=float(rev[1, 2]),
            numerator_effect_denominator_effect_cov=float(rev[1, 3]),
            denominator_effect_denominator_control_mean_cov=float(rev[2, 3]),
        )

    def __add__(self, other):
        if not isinstance(other, SwitchbackRatioStatistic):
            raise TypeError("Can add only another SwitchbackRatioStatistic instance")
        if self.is_baseline != other.is_baseline:
            raise ValueError(
                "Cannot add SwitchbackRatioStatistic instances with different is_baseline values"
            )

        users_array = np.array([self.n_users, other.n_users])

        means = np.array(
            [
                [
                    self.numerator_control_mean,
                    self.numerator_effect,
                    self.denominator_control_mean,
                    self.denominator_effect,
                ],
                [
                    other.numerator_control_mean,
                    other.numerator_effect,
                    other.denominator_control_mean,
                    other.denominator_effect,
                ],
            ]
        )

        covariances = np.array([s._covariance_matrix() for s in (self, other)])

        joint_cov = combine_independent_switchback_covariance(
            covariances=covariances, weights=users_array
        )

        numerator_control_mean = float(np.average(means[:, 0], weights=users_array))
        numerator_effect = float(np.average(means[:, 1], weights=users_array))
        denominator_control_mean = float(np.average(means[:, 2], weights=users_array))
        denominator_effect = float(np.average(means[:, 3], weights=users_array))
        numerator_treatment_mean = float(
            np.average(
                [self.numerator_treatment_mean, other.numerator_treatment_mean],
                weights=users_array,
            )
        )
        denominator_treatment_mean = float(
            np.average(
                [self.denominator_treatment_mean, other.denominator_treatment_mean],
                weights=users_array,
            )
        )
        n_periods = combine_switchback_n_periods(
            observations=[
                switchback_scaling_observations(self),
                switchback_scaling_observations(other),
            ],
            n_periods=[self.n_periods, other.n_periods],
        )
        return SwitchbackRatioStatistic(
            is_baseline=self.is_baseline,
            n=self.n + other.n,
            n_users=self.n_users + other.n_users,
            n_periods=n_periods,
            n_scored=combined_switchback_n_scored([self, other]),
            numerator_control_mean=numerator_control_mean,
            numerator_treatment_mean=numerator_treatment_mean,
            numerator_effect=numerator_effect,
            denominator_control_mean=denominator_control_mean,
            denominator_treatment_mean=denominator_treatment_mean,
            denominator_effect=denominator_effect,
            numerator_control_mean_cov=float(joint_cov[0, 0]),
            numerator_effect_cov=float(joint_cov[1, 1]),
            denominator_control_mean_cov=float(joint_cov[2, 2]),
            denominator_effect_cov=float(joint_cov[3, 3]),
            numerator_effect_numerator_control_mean_cov=float(joint_cov[0, 1]),
            numerator_control_mean_denominator_control_mean_cov=float(joint_cov[0, 2]),
            numerator_control_mean_denominator_effect_cov=float(joint_cov[0, 3]),
            numerator_effect_denominator_control_mean_cov=float(joint_cov[1, 2]),
            numerator_effect_denominator_effect_cov=float(joint_cov[1, 3]),
            denominator_effect_denominator_control_mean_cov=float(joint_cov[2, 3]),
        )


SwitchbackStatistic = Union[SwitchbackMeanStatistic, SwitchbackRatioStatistic]

TestStatistic = Union[
    ProportionStatistic,
    SampleMeanStatistic,
    RegressionAdjustedStatistic,
    RatioStatistic,
    QuantileStatistic,
    QuantileClusteredStatistic,
    RegressionAdjustedRatioStatistic,
    SwitchbackMeanStatistic,
    SwitchbackRatioStatistic,
]

SummableStatistic = Union[
    ProportionStatistic,
    SampleMeanStatistic,
    RegressionAdjustedStatistic,
    RatioStatistic,
    RegressionAdjustedRatioStatistic,
]

BanditStatistic = Union[
    SampleMeanStatistic,
    RatioStatistic,
    RegressionAdjustedStatistic,
]


ScaledImpactStatistic = Union[
    ProportionStatistic,
    SampleMeanStatistic,
    RegressionAdjustedStatistic,
]


@dataclass
class BanditPeriodDataSampleMean:
    stats: List[SampleMeanStatistic]
    weights: List[float]


@dataclass
class BanditPeriodDataRatio:
    stats: List[RatioStatistic]
    weights: List[float]


@dataclass
class BanditPeriodDataCuped:
    stats: List[RegressionAdjustedStatistic]
    weights: List[float]


def create_theta_adjusted_statistics(
    stat_a: TestStatistic, stat_b: TestStatistic
) -> Tuple[TestStatistic, TestStatistic]:
    if (
        isinstance(stat_b, RegressionAdjustedStatistic)
        and isinstance(stat_a, RegressionAdjustedStatistic)
        and (stat_a.theta is None or stat_b.theta is None)
    ):
        theta = compute_theta(stat_a, stat_b)
        if theta == 0:
            # revert to non-RA under the hood if no variance in a time period
            stat_a = stat_a.post_statistic
            stat_b = stat_b.post_statistic
        else:
            # override statistic with theta initialized
            stat_a = replace(stat_a, theta=theta)
            stat_b = replace(stat_b, theta=theta)
    elif (
        isinstance(stat_b, RegressionAdjustedRatioStatistic)
        and isinstance(stat_a, RegressionAdjustedRatioStatistic)
        and (stat_a.theta is None or stat_b.theta is None)
    ):
        theta = compute_theta_regression_adjusted_ratio(stat_a, stat_b)
        if abs(theta) < 1e-8:
            # revert to non-RA under the hood if no variance in a time period
            stat_a = RatioStatistic(
                n=stat_a.n,
                m_statistic=stat_a.m_statistic_post,
                d_statistic=stat_a.d_statistic_post,
                m_d_sum_of_products=stat_a.m_post_d_post_sum_of_products,
            )
            stat_b = RatioStatistic(
                n=stat_b.n,
                m_statistic=stat_b.m_statistic_post,
                d_statistic=stat_b.d_statistic_post,
                m_d_sum_of_products=stat_b.m_post_d_post_sum_of_products,
            )
        else:
            stat_a = replace(stat_a, theta=theta)
            stat_b = replace(stat_b, theta=theta)
    return stat_a, stat_b
