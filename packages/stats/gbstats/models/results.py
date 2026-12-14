from typing import List, Literal, Optional, Tuple, Union

from pydantic.dataclasses import dataclass
import pandas as pd

from gbstats.models.settings import NormalComponent


# Internal results classes
@dataclass
class EffectMomentsResult:
    point_estimate: float
    standard_error: float
    pairwise_sample_size: int
    error_message: Optional[str]
    post_stratification_applied: bool
    control_mean: float = 0.0


@dataclass
class Uplift:
    dist: str
    mean: float
    stddev: float


@dataclass
class EffectMomentsResponse:
    pointEstimate: float
    standardError: float


ResponseCI = Tuple[Optional[float], Optional[float]]


@dataclass
class TestResult:
    expected: float
    ci: ResponseCI
    uplift: Uplift
    errorMessage: Optional[str]
    # Sampling moments of the effect: before any prior or sequential adjustment.
    effectMoments: Optional[EffectMomentsResponse]


RiskType = Literal["absolute", "relative"]


@dataclass
class BayesianTestResult(TestResult):
    chanceToWin: float
    risk: List[float]
    riskType: RiskType


@dataclass
class NormalMixtureBayesianTestResult(BayesianTestResult):
    posteriorComponents: List[NormalComponent]


PValueErrorMessage = Literal[
    "NUMERICAL_PVALUE_NOT_CONVERGED",
    "ALPHA_GREATER_THAN_0.5_FOR_SEQUENTIAL_ONE_SIDED_TEST",
]


@dataclass
class PValueResult:
    p_value: Optional[float] = None
    p_value_error_message: Optional[PValueErrorMessage] = None


# Data classes for return to the back end
@dataclass
class RealizedSettings:
    postStratificationApplied: bool


@dataclass
class AppliedCustomPriorSettings(RealizedSettings):
    customPriorVersion: str


@dataclass
class SkippedCustomPriorSettings(RealizedSettings):
    customPriorSkipped: str


@dataclass
class SingleVariationResult:
    users: Optional[float]
    cr: Optional[float]
    ci: Optional[ResponseCI]


@dataclass
class BanditResult:
    singleVariationResults: Optional[List[SingleVariationResult]]
    currentWeights: Optional[List[float]]
    updatedWeights: Optional[List[float]]
    bestArmProbabilities: Optional[List[float]]
    seed: int
    updateMessage: Optional[str]
    error: Optional[str]
    reweight: bool
    weightsWereUpdated: bool


@dataclass
class MetricStats:
    users: int
    count: int
    stddev: float
    mean: float
    # Cluster experiments only
    sub_count: int = 0


@dataclass
class BaselineResponse:
    cr: float
    value: float
    users: float
    denominator: Optional[float]
    stats: MetricStats


@dataclass
class PowerResponse:
    status: str
    errorMessage: Optional[str]
    firstPeriodPairwiseSampleSize: Optional[float]
    targetMDE: float
    sigmahat2Delta: Optional[float]
    priorProper: Optional[bool]
    priorLiftMean: Optional[float]
    priorLiftVariance: Optional[float]
    upperBoundAchieved: Optional[bool]
    scalingFactor: Optional[float]


@dataclass
class FrequentistTestResult(TestResult):
    pValue: Optional[float]
    pValueErrorMessage: Optional[PValueErrorMessage]


@dataclass
class BayesianVariationResponseIndividual(BayesianTestResult, BaselineResponse):
    realizedSettings: RealizedSettings
    power: Optional[PowerResponse]


@dataclass
class NormalMixtureVariationResponseIndividual(BayesianVariationResponseIndividual):
    posteriorComponents: List[NormalComponent]


@dataclass
class FrequentistVariationResponseIndividual(FrequentistTestResult, BaselineResponse):
    realizedSettings: RealizedSettings
    power: Optional[PowerResponse] = None


VariationResponseIndividual = Union[
    NormalMixtureVariationResponseIndividual,
    BayesianVariationResponseIndividual,
    FrequentistVariationResponseIndividual,
    BaselineResponse,
]


@dataclass
class SupplementalResults:
    cupedUnadjusted: Optional[VariationResponseIndividual] = None
    uncapped: Optional[VariationResponseIndividual] = None
    flatPrior: Optional[VariationResponseIndividual] = None
    unstratified: Optional[VariationResponseIndividual] = None
    noVarianceReduction: Optional[VariationResponseIndividual] = None


@dataclass
class BayesianVariationResponse(BayesianVariationResponseIndividual):
    supplementalResults: Optional[SupplementalResults] = None


@dataclass
class NormalMixtureVariationResponse(NormalMixtureVariationResponseIndividual):
    supplementalResults: Optional[SupplementalResults] = None


@dataclass
class FrequentistVariationResponse(FrequentistVariationResponseIndividual):
    supplementalResults: Optional[SupplementalResults] = None


@dataclass
class BaselineResponseWithSupplementalResults(BaselineResponse):
    supplementalResults: Optional[SupplementalResults] = None


VariationResponse = Union[
    NormalMixtureVariationResponse,
    BayesianVariationResponse,
    FrequentistVariationResponse,
    BaselineResponseWithSupplementalResults,
]


@dataclass
class DimensionResponseIndividual:
    dimension: str
    srm: float
    variations: List[VariationResponseIndividual]

    def to_df(self) -> pd.DataFrame:
        df = pd.DataFrame(self.variations)
        df["dimension"] = self.dimension
        df["srm"] = self.srm
        return df


@dataclass
class DimensionResponse:
    dimension: str
    srm: float
    variations: List[VariationResponse]

    def to_df(self) -> pd.DataFrame:
        df = pd.DataFrame(self.variations)
        df["variation"] = df.index
        df["dimension"] = self.dimension
        df["srm"] = self.srm
        return df


@dataclass
class ExperimentMetricAnalysisResult:
    unknownVariations: List[str]
    multipleExposures: float
    dimensions: List[DimensionResponse]
    error: Optional[str] = None
    traceback: Optional[str] = None


@dataclass
class ExperimentMetricAnalysis:
    metric: str
    analyses: List[ExperimentMetricAnalysisResult]


@dataclass
class MultipleExperimentMetricAnalysis:
    id: str
    results: List[ExperimentMetricAnalysis]
    banditResult: Optional[BanditResult]
    error: Optional[str]
    traceback: Optional[str]
