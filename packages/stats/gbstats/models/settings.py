from math import isclose
from typing import Annotated, Any, Dict, List, Literal, Optional, Union
from pydantic import Field, FiniteFloat
from pydantic.dataclasses import dataclass

# Types
DifferenceType = Literal["relative", "absolute", "scaled"]
StatsEngine = Literal["bayesian", "frequentist"]
UnadjustedStatisticType = Literal["ratio", "mean", "quantile_event", "quantile_unit"]
RegressionAdjustedStatisticType = Literal["ratio_ra", "mean_ra"]
StatisticType = Union[UnadjustedStatisticType, RegressionAdjustedStatisticType]
MetricType = Literal["binomial", "count", "quantile"]
BusinessMetricType = Literal["goal", "guardrail", "secondary"]


@dataclass
class AnalysisSettingsForStatsEngine:
    var_names: List[str]
    var_ids: List[str]
    weights: List[float]
    baseline_index: int = 0
    dimension: str = ""
    stats_engine: StatsEngine = "bayesian"
    # No longer read; kept so that callers that still pass it do not break.
    p_value_corrected: bool = False
    sequential_testing_enabled: bool = False
    sequential_tuning_parameter: float = 5000
    difference_type: DifferenceType = "relative"
    phase_length_days: float = 1
    alpha: float = 0.05
    max_dimensions: int = 20
    traffic_percentage: float = 1
    # No longer read; kept so that callers that still pass them do not break.
    num_goal_metrics: int = 1
    num_guardrail_metrics: int = 0
    one_sided_intervals: bool = False
    use_covariate_as_response: bool = False
    post_stratification_enabled: bool = False
    is_cluster_experiment: bool = False


@dataclass
class BanditWeightsSinglePeriod:
    date: str
    weights: List[float]
    total_users: int  # sample size across all variations


@dataclass
class BanditSettingsForStatsEngine:
    var_names: List[str]
    var_ids: List[str]
    current_weights: List[float]
    reweight: bool = True
    decision_metric: str = ""
    bandit_weights_seed: int = 100
    min_variation_weight: float = 0.01
    # we can delete the bottom two attributes, which are currently used in sim study testing
    weight_by_period: bool = True
    top_two: bool = False


ExperimentMetricQueryResponseRows = List[Dict[str, Union[str, int, float]]]
VarIdMap = Dict[str, int]


@dataclass
class QueryResultsForStatsEngine:
    rows: ExperimentMetricQueryResponseRows
    metrics: List[Optional[str]]
    sql: Optional[str] = None


@dataclass
class NormalComponent:
    mean: FiniteFloat
    stddev: Annotated[FiniteFloat, Field(gt=0)]
    weight: Annotated[FiniteFloat, Field(ge=0, le=1)]


@dataclass
class NormalMixturePrior:
    type: Literal["normalMixture"]
    version: Annotated[str, Field(min_length=1)]
    components: Annotated[List[NormalComponent], Field(min_length=1, max_length=64)]
    minUsersPerVariation: Annotated[int, Field(ge=0)] = 0
    maxStandardError: Optional[Annotated[FiniteFloat, Field(gt=0)]] = None

    def __post_init__(self):
        if not isclose(
            sum(c.weight for c in self.components), 1, rel_tol=0, abs_tol=1e-6
        ):
            raise ValueError("Normal mixture weights must sum to one")


@dataclass
class MetricSettingsForStatsEngine:
    id: str
    name: str
    statistic_type: StatisticType
    main_metric_type: MetricType
    inverse: bool = False
    prior_proper: bool = False
    prior_mean: float = 0
    prior_stddev: float = 0.1
    keep_theta: bool = False
    denominator_metric_type: Optional[MetricType] = None
    covariate_metric_type: Optional[MetricType] = None
    quantile_value: Optional[float] = None
    business_metric_type: Optional[List[BusinessMetricType]] = None
    target_mde: float = 0.01
    compute_uncapped_metric: bool = False
    scale_by_sub_unit_count: bool = False
    custom_prior: Optional[NormalMixturePrior] = None


@dataclass
class DataForStatsEngine:
    metrics: Dict[str, MetricSettingsForStatsEngine]
    analyses: List[AnalysisSettingsForStatsEngine]
    query_results: List[QueryResultsForStatsEngine]
    bandit_settings: Optional[BanditSettingsForStatsEngine]


@dataclass
class ExperimentDataForStatsEngine:
    id: str
    data: Dict[str, Any]
