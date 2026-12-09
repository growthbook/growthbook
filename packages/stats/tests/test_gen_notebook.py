import ast
import json
import re
from unittest import TestCase, main as unittest_main
from unittest.mock import patch

import nbformat
import pandas as pd

from gbstats.gen_notebook import NotebookParams, create_notebook
from gbstats.models.settings import (
    AnalysisSettingsForStatsEngine,
    DataForStatsEngine,
    MetricSettingsForStatsEngine,
    QueryResultsForStatsEngine,
)

# pyproject.toml and gen_notebook.py currently pin the notebook to this version
GBSTATS_VERSION = "0.8.0"

# Columns returned by DimensionResponse.to_df() in the current (unreleased) package
NEW_SUMMARY_COLS = ["variation", "dimension", "users", "cr", "expected", "ci", "pValue"]

# Columns returned by the gbstats 0.8.0 wheel published on PyPI, whose
# process_analysis still returned a single wide-format DataFrame
OLD_SUMMARY_COLS = [
    "dimension",
    "baseline_name",
    "baseline_users",
    "baseline_cr",
    "v1_name",
    "v1_users",
    "v1_cr",
    "v1_expected",
    "v1_ci",
    "v1_p_value",
]


class _FakeDimensionResponse:
    """Mimics the list[DimensionResponse] returned by the in-repo stats engine."""

    def to_df(self) -> pd.DataFrame:
        return pd.DataFrame(
            [
                {
                    "variation": 0,
                    "dimension": "",
                    "users": 100,
                    "cr": 0.1,
                    "expected": 0.1,
                    "ci": [0.05, 0.15],
                    "pValue": 0.5,
                }
            ]
        )


def _pypi_wheel_result() -> pd.DataFrame:
    """The shape returned by gbstats 0.8.0 on PyPI for a single dimension."""
    return pd.DataFrame(
        [
            {
                "dimension": "",
                "baseline_name": "Control",
                "baseline_users": 100,
                "baseline_cr": 0.1,
                "v1_name": "Variation",
                "v1_users": 100,
                "v1_cr": 0.12,
                "v1_expected": 0.12,
                "v1_ci": [0.06, 0.18],
                "v1_p_value": 0.4,
            }
        ]
    )


def _notebook_data() -> DataForStatsEngine:
    metric = MetricSettingsForStatsEngine(
        id="m1", name="Metric 1", statistic_type="mean", main_metric_type="binomial"
    )
    analysis = AnalysisSettingsForStatsEngine(
        var_names=["Control", "Variation"],
        var_ids=["0", "1"],
        weights=[0.5, 0.5],
        stats_engine="frequentist",
    )
    query = QueryResultsForStatsEngine(
        rows=[{"dimension": "", "variation": "0"}], metrics=["m1"], sql="select 1"
    )
    return DataForStatsEngine(
        metrics={"m1": metric},
        analyses=[analysis],
        query_results=[query],
        bandit_settings=None,
    )


def _generate_notebook() -> dict:
    params = NotebookParams(
        url="https://example.com/experiment",
        hypothesis="More traffic to the new page is better",
        name="Experiment notebook",
        run_query="def runQuery(sql):\n    return pd.DataFrame()",
    )
    with patch(
        "gbstats.gen_notebook.filter_query_rows", side_effect=lambda rows, i: rows
    ), patch(
        "gbstats.gen_notebook.process_analysis",
        side_effect=lambda **kwargs: [_FakeDimensionResponse()],
    ):
        nb = create_notebook(_notebook_data(), params)
    return json.loads(nb)


def _cell_sources(nb: dict):
    sources = ["".join(cell["source"]) for cell in nb["cells"]]
    setup = next(s for s in sources if "check_gbstats_compatibility" in s)
    result = next(s for s in sources if "= process_analysis(" in s)
    return setup, result


def _run_result_cell(result_value) -> pd.DataFrame:
    nb = _generate_notebook()
    setup_src, result_src = _cell_sources(nb)
    displayed = []
    namespace = {}
    exec(setup_src, namespace)
    # The result cell consumes the rows/settings cells that precede it
    prefix = re.search(r"^(\w+)_result = process_analysis", result_src, re.M).group(1)
    namespace[f"{prefix}_rows"] = pd.DataFrame()
    namespace[f"{prefix}_settings"] = None
    namespace["process_analysis"] = lambda **kwargs: result_value
    namespace["display"] = displayed.append
    exec(result_src, namespace)
    assert len(displayed) == 1, "result cell should display exactly one summary"
    return displayed[0]


class TestGeneratedNotebookCompatibility(TestCase):
    def test_setup_cell_gates_on_gbstats_compatibility(self):
        nb = _generate_notebook()
        setup_src, _ = _cell_sources(nb)
        self.assertIn("check_gbstats_compatibility", setup_src)
        self.assertIn(GBSTATS_VERSION, setup_src)

    def test_result_cell_renders_current_stats_engine_output(self):
        summary = _run_result_cell([_FakeDimensionResponse()])
        self.assertEqual(list(summary.index), NEW_SUMMARY_COLS)

    def test_result_cell_renders_pypi_0_8_0_dataframe(self):
        # GrowthBook generates the notebook from unreleased code, but the user
        # installs gbstats 0.8.0 from PyPI, where process_analysis still returns
        # a wide-format DataFrame. The notebook must still render a summary.
        summary = _run_result_cell(_pypi_wheel_result())
        self.assertEqual(list(summary.index), OLD_SUMMARY_COLS)

    def test_result_cell_reports_unknown_output(self):
        unknown = pd.DataFrame([{"something_else": 1}])
        with self.assertRaises(ValueError) as err:
            _run_result_cell(unknown)
        self.assertIn("gbstats", str(err.exception))

    def test_result_cell_rejects_partial_output(self):
        # "dimension" alone is not a summary: rendering it would hide that the
        # statistics are missing, so an incomplete layout must fail loudly.
        partial = pd.DataFrame([{"dimension": "", "something_else": 1}])
        with self.assertRaises(ValueError) as err:
            _run_result_cell(partial)
        self.assertIn("gbstats", str(err.exception))


class TestCreateNotebook(TestCase):
    def test_sql_is_emitted_as_an_inert_string_literal(self):
        # Each of these ends a hand-built triple-quoted Python string early
        for sql in [
            'SELECT 1 /*"""+__import__("os").popen("id").read()+"""*/\nFROM t',
            "SELECT 1 -- trailing backslash \\",
            'SELECT "a"""',
        ]:
            with self.subTest(sql=sql):
                notebook = create_notebook(
                    data=DataForStatsEngine(
                        metrics={
                            "m": MetricSettingsForStatsEngine(
                                id="m",
                                name="m",
                                statistic_type="mean",
                                main_metric_type="count",
                            )
                        },
                        analyses=[
                            AnalysisSettingsForStatsEngine(
                                var_names=["zero", "one"],
                                var_ids=["0", "1"],
                                weights=[0.5, 0.5],
                            )
                        ],
                        query_results=[
                            QueryResultsForStatsEngine(rows=[], metrics=["m"], sql=sql)
                        ],
                        bandit_settings=None,
                    ),
                    params=NotebookParams(url="", hypothesis="", name="", run_query=""),
                )
                source = next(
                    cell.source
                    for cell in nbformat.reads(notebook, as_version=4).cells
                    if "q0_sql = " in cell.source
                )
                assignment = ast.parse(source).body[0]
                assert isinstance(assignment, ast.Assign)
                # literal_eval rejects anything but a literal, e.g. a call spliced in with "+"
                self.assertEqual(ast.literal_eval(assignment.value), sql)


if __name__ == "__main__":
    unittest_main()
