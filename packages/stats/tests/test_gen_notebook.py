import ast
from unittest import TestCase, main as unittest_main

import nbformat

from gbstats.gen_notebook import NotebookParams, create_notebook
from gbstats.models.settings import (
    AnalysisSettingsForStatsEngine,
    DataForStatsEngine,
    MetricSettingsForStatsEngine,
    QueryResultsForStatsEngine,
)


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
