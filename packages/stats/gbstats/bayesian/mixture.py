from typing import List, cast

import numpy as np
from scipy.optimize import brentq
from scipy.special import ndtr, ndtri, softmax

from gbstats.models.results import NormalMixtureBayesianTestResult, RiskType, Uplift
from gbstats.models.settings import NormalComponent


def _mixture_quantile(
    p: float, weights: np.ndarray, means: np.ndarray, stddevs: np.ndarray
) -> float:
    # The mixture quantile lies between the smallest and largest component quantiles.
    component_quantiles = (means + ndtri(p) * stddevs)[weights > 0]
    lo, hi = float(min(component_quantiles)), float(max(component_quantiles))

    def residual(x):
        return weights @ ndtr((x - means) / stddevs) - p

    if lo == hi or residual(lo) >= 0:
        return lo
    if residual(hi) <= 0:
        return hi
    return cast(
        float, brentq(residual, lo, hi, xtol=float(np.finfo(float).tiny), maxiter=1024)
    )


def normal_mixture_result(
    estimate: float,
    standard_error: float,
    components: List[NormalComponent],
    scale: float,
    alpha: float,
    inverse: bool,
    risk_type: RiskType,
) -> NormalMixtureBayesianTestResult:
    prior_means = np.array([c.mean for c in components]) * scale
    prior_sds = np.array([c.stddev for c in components]) * scale
    prior_weights = np.array([c.weight for c in components])

    # Each component's marginal likelihood under the observed estimate.
    marginal_sds = np.hypot(prior_sds, standard_error)
    active = prior_weights > 0
    z = np.abs((estimate - prior_means[active]) / marginal_sds[active])
    # Subtract the smallest squared residual before normalizing the log likelihoods.
    closest = z.min()
    with np.errstate(over="ignore"):
        log_likelihood = -(z - closest) * (0.5 * z + 0.5 * closest) - np.log(
            marginal_sds[active]
        )
    weights = np.zeros_like(prior_weights)
    weights[active] = softmax(np.log(prior_weights[active]) + log_likelihood)

    prior_fraction = (standard_error / marginal_sds) ** 2
    data_fraction = (prior_sds / marginal_sds) ** 2
    means = prior_fraction * prior_means + data_fraction * estimate
    stddevs = np.minimum(prior_sds, standard_error) * (
        np.maximum(prior_sds, standard_error) / marginal_sds
    )
    mean = float(weights @ means)
    # Center first to preserve the within-component variance at nonzero means.
    sd = float(np.hypot.reduce(np.sqrt(weights) * np.hypot(stddevs, means - mean)))

    z = means / stddevs
    chance = float(np.clip(weights @ ndtr(-z if inverse else z), 0, 1))
    # Both expected losses share the same small tail term.
    with np.errstate(over="ignore"):
        density = np.exp(-0.5 * z**2) / np.sqrt(2 * np.pi)
    tail = np.maximum(0, stddevs * density - np.abs(means) * ndtr(-np.abs(z)))
    risk = [
        float(weights @ (np.maximum(means, 0) + tail)),
        float(weights @ (np.maximum(-means, 0) + tail)),
    ]
    lower = _mixture_quantile(alpha / 2, weights, means, stddevs)
    upper = -_mixture_quantile(alpha / 2, weights, -means, stddevs)
    return NormalMixtureBayesianTestResult(
        expected=mean,
        ci=(lower, upper),
        uplift=Uplift(dist="normal_mixture", mean=mean, stddev=sd),
        chanceToWin=chance,
        risk=risk[::-1] if inverse else risk,
        riskType=risk_type,
        posteriorComponents=[
            NormalComponent(mean=m, stddev=s, weight=w)
            for m, s, w in zip(means, stddevs, weights)
        ],
        errorMessage=None,
    )
