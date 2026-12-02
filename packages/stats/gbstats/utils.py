import importlib.metadata
from typing import List, Optional, Sequence, Tuple, Union

import packaging.version
import numpy as np
from scipy.stats import truncnorm
from scipy.stats.distributions import chi2  # type: ignore
from scipy.stats import norm  # type: ignore
import scipy.linalg as la
from dataclasses import dataclass


def check_gbstats_compatibility(nb_version: str) -> None:
    gbstats_version = importlib.metadata.version("gbstats")
    if packaging.version.parse(nb_version) > packaging.version.parse(gbstats_version):
        raise ValueError(
            f"""Current gbstats version: {gbstats_version}. {nb_version} or later is needed.
                Use `pip install gbstats=={nb_version}` to install the needed version."""
        )


def frequentist_diff(mean_a, mean_b, relative, mean_a_unadjusted=None) -> float:
    if not mean_a_unadjusted:
        mean_a_unadjusted = mean_a
    if relative:
        return (mean_b - mean_a) / abs(mean_a_unadjusted)
    else:
        return mean_b - mean_a


def frequentist_variance(var_a, mean_a, n_a, var_b, mean_b, n_b, relative) -> float:
    if relative:
        return variance_of_ratios(mean_b, var_b / n_b, mean_a, var_a / n_a, 0)
    else:
        return var_b / n_b + var_a / n_a


def truncated_normal_mean(mu, sigma, a, b) -> float:
    # parameterized in scipy.stats as number of sds from mu
    # rescaling for readability
    alpha, beta = (a - mu) / sigma, (b - mu) / sigma
    THRESHOLD = 1e3
    # Mills-ratio asymptotic for extreme tails. scipy's truncnorm loses precision
    # once the standardized bound |beta| >~ 1e4 (catastrophic cancellation in
    # exp(logpdf - log_ndtr)) and overflows once |beta| >~ 1e9. At |beta| >= 1e3
    # the first-order Mills expansion E[X|X<b] = b + sigma**2/(b - mu) is already
    # accurate to <1e-6 relative error, so switch to it and avoid scipy entirely.
    if a == -np.inf and beta <= -THRESHOLD:
        return float(b + sigma / beta)  # = b + sigma**2 / (b - mu)
    if b == np.inf and alpha >= THRESHOLD:
        return float(a + sigma / alpha)
    mn, _, _, _ = truncnorm.stats(alpha, beta, loc=mu, scale=sigma, moments="mvsk")
    return float(mn)


# given numerator random variable M (mean = mean_m, var = var_m),
# denominator random variable D (mean = mean_d, var = var_d),
# and covariance cov_m_d, what is the variance of M / D?
def variance_of_ratios(mean_m, var_m, mean_d, var_d, cov_m_d) -> float:
    if mean_d == 0:
        return 0
    return (
        var_m / mean_d**2
        + var_d * mean_m**2 / mean_d**4
        - 2 * cov_m_d * mean_m / mean_d**3
    )


# Run a chi-squared test to make sure the observed traffic split matches the expected one
def check_srm(users: List[int], weights: List[float]) -> float:
    # Convert count of users into ratios
    total_observed = sum(users)
    if not total_observed:
        return 1

    total_weight = sum(weights)
    x = 0
    for i, o in enumerate(users):
        if weights[i] <= 0:
            continue
        e = weights[i] / total_weight * total_observed
        x = x + ((o - e) ** 2) / e

    return chi2.sf(x, len(users) - 1)  # type: ignore


def gaussian_credible_interval(
    mean_diff: float, std_diff: float, alpha: float
) -> Tuple[float, float]:
    ci = norm.ppf([alpha / 2, 1 - alpha / 2], mean_diff, std_diff)
    return (ci[0], ci[1])


# Remove when upgrading to Python 3.10
def isinstance_union(obj, union):
    if hasattr(union, "__args__"):
        return any(isinstance(obj, arg) for arg in union.__args__)
    return isinstance(obj, union)


def is_statistically_significant(ci: List[float]) -> bool:
    return ci[0] > 0 or ci[1] < 0


# given X ~ multinomial(1, nu), what is the covariance matrix of X?
def multinomial_covariance(nu: np.ndarray) -> np.ndarray:
    """
    Calculate the covariance matrix for a multinomial distribution.

    Args:
        nu: A numpy array of probabilities that sum to 1

    Returns:
        A numpy array representing the covariance matrix
    """
    return np.diag(nu) - np.outer(nu, nu)


@dataclass
class MatrixInversionResult:
    """
    Represents the result of a symmetric matrix inversion operation.
    """

    success: bool
    inverse: Optional[np.ndarray] = None
    error: Optional[str] = None


def invert_symmetric_matrix(v: np.ndarray) -> MatrixInversionResult:
    """
    Inverts a symmetric positive-definite matrix and returns a dataclass
    with the result or an error message.

    Args:
        v: A symmetric positive-definite matrix.

    Returns:
        A MatrixInversionResult object containing either the inverse and log_det
        (if successful) or an error message (if unsuccessful).
    """
    n = v.shape[0]
    if v.shape[1] != n:
        return MatrixInversionResult(
            success=False, error="Input matrix must be square."
        )

    try:
        # Compute the Cholesky factorization of v
        v_cholesky = la.cholesky(v, lower=True, check_finite=True)
        # Compute the inverse of v using the Cholesky factorization
        # cho_solve solves Ax=B for x. Here, A is v (via its Cholesky factor)
        # and B is the identity matrix, so x will be inv(v).
        v_inv = la.cho_solve((v_cholesky, True), np.identity(n))

        # Return a success object with the results
        return MatrixInversionResult(
            success=True,
            inverse=v_inv,
        )

    except la.LinAlgError as e:
        # Catch the specific error raised by the LAPACK routine for non-positive-definite matrices
        return MatrixInversionResult(
            success=False, error=f"Matrix is not positive-definite: {e}"
        )
    except Exception as e:
        # Catch any other unexpected errors during computation
        return MatrixInversionResult(
            success=False, error=f"An unexpected error occurred: {e}"
        )


def standardize_weights(
    weights: Union[Sequence[float], np.ndarray],
) -> List[float]:
    """
    Standardize a list of weights to sum to 1.
    """
    if sum(weights) == 0:
        raise ValueError("Weights must not be all zero")
    return [weight / sum(weights) for weight in weights]


def weighted_covariance(
    weights: Union[Sequence[float], np.ndarray],
    means: Union[Sequence[Union[Sequence[float], np.ndarray]], np.ndarray],
    covariances: Union[
        Sequence[Union[Sequence[Sequence[float]], np.ndarray]], np.ndarray
    ],
) -> np.ndarray:
    """
    Combine per-stratum mean vectors and covariance matrices into the joint
    covariance of the mixture, using the law of total covariance:

        Cov(X) = E[Cov(X | stratum)] + Cov(E[X | stratum])
               = sum_k w_k * Sigma_k                                (within)
               + sum_k w_k * (mu_k - mu_bar)(mu_k - mu_bar)^T        (between)

    where the w_k are the normalized weights, mu_k the stratum mean vectors,
    Sigma_k the stratum covariance matrices, and mu_bar = sum_k w_k * mu_k.

    Args:
        weights: One weight per stratum (need not be normalized).
        means: One mean vector (length d) per stratum.
        covariances: One d x d covariance matrix per stratum.

    Returns:
        The d x d joint covariance matrix.
    """
    if not (len(weights) == len(means) == len(covariances)):
        raise ValueError("weights, means, and covariances must have the same length")
    if len(means) == 0:
        raise ValueError("At least one stratum is required")

    mean_matrix = np.asarray(means, dtype=float)  # K x d
    cov_array = np.asarray(covariances, dtype=float)  # K x d x d

    if mean_matrix.ndim != 2:
        raise ValueError("means must be a list of 1-D vectors of equal length")
    num_strata, dim = mean_matrix.shape
    if cov_array.shape != (num_strata, dim, dim):
        raise ValueError(
            "each covariance must be a d x d matrix matching the mean length"
        )

    # Weighted mean vector, computed component-wise with the provided helper so
    # the weighting convention matches weighted_mean exactly.
    mean_bar = np.average(mean_matrix, axis=0, weights=weights)

    # Normalized weights (sum to 1) for the law-of-total-covariance terms.
    w = np.asarray(standardize_weights(weights), dtype=float)

    # Within-stratum term: E[Cov(X | stratum)] = sum_k w_k * Sigma_k
    within = np.tensordot(w, cov_array, axes=(0, 0))  # d x d

    # Between-stratum term: Cov(E[X | stratum]) = sum_k w_k * dev_k dev_k^T
    deviations = mean_matrix - mean_bar  # K x d
    between = (w[:, None] * deviations).T @ deviations  # d x d

    return within + between
