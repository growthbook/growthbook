import numpy as np
import pytest
from pydantic import ValidationError

from gbstats.bayesian.mixture import normal_mixture_result
from gbstats.models.settings import NormalComponent, NormalMixturePrior


def posterior(components, estimate, se):
    return normal_mixture_result(estimate, se, components, 1, 0.05, False, "relative")


def test_mixture_summaries_against_draws():
    result = posterior(
        [NormalComponent(-0.012, 0.002, 0.7), NormalComponent(0.014, 0.004, 0.3)],
        0.001,
        0.01,
    )
    components = result.posteriorComponents
    rng = np.random.default_rng(8000)
    indices = rng.choice(len(components), size=200000, p=[c.weight for c in components])
    draws = rng.normal(
        np.array([c.mean for c in components])[indices],
        np.array([c.stddev for c in components])[indices],
    )
    assert result.chanceToWin == pytest.approx(np.mean(draws > 0), abs=0.004)
    np.testing.assert_allclose(
        result.ci, np.quantile(draws, [0.025, 0.975]), atol=0.0001
    )
    np.testing.assert_allclose(
        result.risk,
        [np.maximum(draws, 0).mean(), np.maximum(-draws, 0).mean()],
        atol=0.0001,
    )


def test_chance_to_win_stays_within_probability_bounds():
    result = posterior(
        [NormalComponent(0, 0.01, 0.85), NormalComponent(0, 0.1, 0.15)],
        0.053,
        0.0017,
    )
    assert 0 <= result.chanceToWin <= 1


def test_small_posterior_variance_around_nonzero_mean():
    result = posterior([NormalComponent(1, 1e-9, 1)], 1, 1e-9)
    assert result.uplift.stddev == pytest.approx(1e-9 / np.sqrt(2), rel=1e-10, abs=0)
    assert result.expected == pytest.approx(1)


def test_log_weights_survive_underflowing_likelihoods():
    result = posterior(
        [NormalComponent(0, 0.001, 0.3), NormalComponent(0, 0.1, 0.7)],
        10,
        0.01,
    )
    assert [c.weight for c in result.posteriorComponents] == [0, 1]
    assert np.all(np.isfinite([result.expected, *result.ci, *result.risk]))


def test_narrow_zero_component_and_zero_weight():
    result = posterior(
        [NormalComponent(0, 1e-15, 1), NormalComponent(1, 1, 0)], 0.015, 0.006
    )
    assert [c.weight for c in result.posteriorComponents] == [1, 0]
    assert result.chanceToWin == pytest.approx(0.5)
    assert result.uplift.stddev == pytest.approx(1e-15, rel=1e-12, abs=0)
    assert result.ci[0] < 0 < result.ci[1]


@pytest.mark.parametrize(
    "components",
    [
        [],
        [(0, 1, 1 / 65)] * 65,
        [(0, 0, 1)],
        [(0, -1, 1)],
        [(np.nan, 1, 1)],
        [(0, np.inf, 1)],
        [(0, 1, np.nan)],
        [(0, 1, -0.1), (0, 1, 1.1)],
        [(0, 1, 0.9)],
    ],
)
def test_invalid_components(components):
    with pytest.raises(ValidationError):
        NormalMixturePrior(
            type="normalMixture",
            version="v1",
            components=[dict(mean=m, stddev=s, weight=w) for m, s, w in components],
        )
