import { Box, Flex, IconButton } from "@radix-ui/themes";
import { PopulationDataInterface } from "shared/types/population-data";
import { useEffect, useState } from "react";
import { BsThreeDotsVertical } from "react-icons/bs";
import Field from "@/components/Forms/Field";
import {
  postPopulationData,
  setMetricDataFromPopulationData,
} from "@/components/PowerCalculation/power-calculation-utils";
import { PowerCalculationForm } from "@/components/PowerCalculation/PowerCalculationSettingsModal";
import { MetricParamsInput } from "@/components/PowerCalculation/PowerCalculationSettingsModal/MetricInputs";
import AsyncQueriesModal from "@/components/Queries/AsyncQueriesModal";
import RunQueriesButton from "@/components/Queries/RunQueriesButton";
import ViewAsyncQueriesButton from "@/components/Queries/ViewAsyncQueriesButton";
import Callout from "@/ui/Callout";
import { DropdownMenu, DropdownMenuItem } from "@/ui/DropdownMenu";
import Tooltip from "@/components/Tooltip/Tooltip";
import useApi from "@/hooks/useApi";
import { useAuth } from "@/services/auth";
import { useDefinitions } from "@/services/DefinitionsContext";
import { useUser } from "@/services/UserContext";

const DataInput = ({
  form,
  engineType,
  metricsEditable,
}: {
  form: PowerCalculationForm;
  engineType: "bayesian" | "frequentist";
  metricsEditable: boolean;
}) => {
  const metrics = form.getValues("metrics");
  const metricIds = Object.keys(metrics);

  const usersPerWeek = form.watch("usersPerWeek");
  const isUsersPerDayInvalid = usersPerWeek !== undefined && usersPerWeek <= 0;

  return (
    <Flex direction="column" gap="4">
      <Field
        label={
          <>
            Estimated Users Per Week{" "}
            <Tooltip
              popperClassName="text-left"
              body="Total users across all variations"
              tipPosition="right"
            />
          </>
        }
        type="number"
        {...form.register("usersPerWeek", {
          valueAsNumber: true,
        })}
        disabled={!metricsEditable}
        className={isUsersPerDayInvalid ? "border border-danger" : undefined}
        containerStyle={{ marginBottom: 0 }}
        helpText={
          isUsersPerDayInvalid ? (
            <div className="text-danger">Must be greater than 0</div>
          ) : undefined
        }
      />
      <Box>
        {metricIds.map((metricId) => (
          <MetricParamsInput
            key={metricId}
            metricId={metricId}
            engineType={engineType}
            form={form}
            disableValue={!metricsEditable}
          />
        ))}
      </Box>
    </Flex>
  );
};

const ResetText = ({
  form,
  metricsEditable,
  setMetricsEditable,
}: {
  form: PowerCalculationForm;
  metricsEditable: boolean;
  setMetricsEditable: (value: boolean) => void;
}) => {
  const metrics = form.getValues("metrics");

  if (metricsEditable) {
    return (
      <Tooltip body="Reset to data values" usePortal={true} tipPosition="top">
        <a
          role="button"
          onClick={() => {
            const savedData = form.getValues("savedData");
            let savedMetrics = {};
            for (const [id, m] of Object.entries(metrics)) {
              const oldMetricValues = savedData?.metrics[id];
              if (oldMetricValues) {
                savedMetrics = {
                  ...savedMetrics,
                  [id]: {
                    ...oldMetricValues,
                    // don't override effect size
                    effectSize: m.effectSize,
                    overrideMetricLevelSettings: m.overrideMetricLevelSettings,
                    overridePriorLiftMean: m.overridePriorLiftMean,
                    overridePriorLiftStandardDeviation:
                      m.overridePriorLiftStandardDeviation,
                    overrideProper: m.overrideProper,
                  },
                };
              } else {
                savedMetrics = {
                  ...savedMetrics,
                  [id]: m,
                };
              }
            }

            form.setValue("customizedMetrics", false);
            form.setValue("metrics", savedMetrics);
            form.setValue("usersPerWeek", savedData?.usersPerWeek);
            setMetricsEditable(false);
          }}
        >
          Reset to data values.
        </a>
      </Tooltip>
    );
  }

  return (
    <a
      role="button"
      onClick={() => {
        setMetricsEditable(true);
        form.setValue("customizedMetrics", true);
      }}
    >
      Customize values.
    </a>
  );
};

const PopulationDataQueryInput = ({
  form,
  engineType,
}: {
  form: PowerCalculationForm;
  engineType: "bayesian" | "frequentist";
}) => {
  const { apiCall } = useAuth();
  const { permissionsUtil } = useUser();
  const { getDatasourceById } = useDefinitions();

  const [dropdownOpen, setDropdownOpen] = useState<boolean>(false);
  const [queryModalOpen, setQueryModalOpen] = useState<boolean>(false);
  const [metricsEditable, setMetricsEditable] = useState<boolean>(true);

  const metricValuesData = form.watch("metricValuesData");
  const metricValuesSourceId = metricValuesData?.sourceId;
  const datasource = metricValuesData?.datasource;
  const metricValuesPopulationId = metricValuesData?.populationId;
  const datasourceProjects = datasource
    ? getDatasourceById(datasource)?.projects
    : [];

  const customizedMetrics = form.getValues("customizedMetrics");

  const canRunPopulationQuery = permissionsUtil.canRunPopulationDataQueries({
    projects: datasourceProjects ?? [],
  });

  const {
    data,
    error: getError,
    mutate,
  } = useApi<{
    populationData: PopulationDataInterface;
  }>(`/population-data/${metricValuesPopulationId}`, {
    shouldRun: () => !!metricValuesPopulationId,
  });

  const populationData = data?.populationData;

  const [error, setError] = useState<string | undefined>(undefined);
  const selectError = form.watch("metricValuesData.error");

  useEffect(() => {
    setError(getError?.message ?? selectError);
  }, [getError, setError, selectError]);

  useEffect(() => {
    if (populationData?.status === "success" && !customizedMetrics) {
      setMetricDataFromPopulationData({ populationData, form });
      setMetricsEditable(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [populationData]);

  if (!metricValuesSourceId) return null;

  // TODO add url sharing and save populationId + metric
  return (
    <>
      {queryModalOpen ? (
        <AsyncQueriesModal
          queries={populationData?.queries?.map((q) => q.query) ?? []}
          savedQueries={[]}
          error={populationData?.error}
          close={() => setQueryModalOpen(false)}
        />
      ) : null}
      <Flex direction="column" gap="6">
        <Flex direction="column" gap="2">
          <Flex align="center" gap="3" wrap="wrap">
            <Box flexGrow="1">
              Compute metric values using last 8 weeks of data from{" "}
              <strong>{form.watch("metricValuesData.sourceName")}</strong>.
            </Box>
            {canRunPopulationQuery && (
              <RunQueriesButton
                icon="refresh"
                cta={
                  populationData?.status === "success"
                    ? "Refresh Data"
                    : "Get Data"
                }
                mutate={mutate}
                model={
                  populationData ?? {
                    queries: [],
                    runStarted: new Date(),
                  }
                }
                cancelEndpoint={`/population-data/${populationData?.id}/cancel`}
                onSubmit={async () => {
                  try {
                    form.setValue("customizedMetrics", false);
                    const res = await postPopulationData({
                      form,
                      apiCall,
                      force: true,
                    });
                    form.setValue(
                      "metricValuesData.populationId",
                      res.populationData?.id,
                    );
                    setMetricsEditable(false);
                    mutate();
                  } catch (e) {
                    setError(e.message);
                  }
                }}
              />
            )}
            <DropdownMenu
              trigger={
                <IconButton
                  type="button"
                  variant="ghost"
                  color="gray"
                  radius="full"
                  size="2"
                  highContrast
                >
                  <BsThreeDotsVertical size={18} />
                </IconButton>
              }
              open={dropdownOpen}
              onOpenChange={(o) => {
                setDropdownOpen(!!o);
              }}
              menuPlacement="end"
            >
              <DropdownMenuItem
                onClick={() => {
                  setQueryModalOpen(true);
                  setDropdownOpen(false);
                }}
                disabled={!populationData?.queries?.length}
              >
                View Queries
              </DropdownMenuItem>
            </DropdownMenu>
          </Flex>
          {populationData?.status === "error" ? (
            <Callout status="error">
              Queries failed. Investigate the issue, pick a different population
              and/or metric, or enter values manually.
              <br />
              <ViewAsyncQueriesButton
                queries={populationData?.queries?.map((q) => q.query) ?? []}
                error={populationData?.error}
                icon={null}
                hideQueryCount={true}
                className="btn btn-link p-0 pt-1"
              />
            </Callout>
          ) : error ? (
            <Callout status="error">
              Error starting queries: Try a different population and/or metric
              or enter values manually.
              <br />
              {error}
            </Callout>
          ) : null}
        </Flex>
        {populationData?.status === "error" || error ? (
          <DataInput
            form={form}
            engineType={engineType}
            metricsEditable={true}
          />
        ) : null}
        {populationData?.status === "success" ? (
          <Flex direction="column" gap="4">
            <Box>
              Metric values below pre-filled from query data.{" "}
              <ResetText
                form={form}
                metricsEditable={metricsEditable}
                setMetricsEditable={setMetricsEditable}
              />
            </Box>
            <DataInput
              form={form}
              engineType={engineType}
              metricsEditable={metricsEditable}
            />
          </Flex>
        ) : null}
      </Flex>
    </>
  );
};

const ExperimentDataInput = ({
  form,
  engineType,
}: {
  form: PowerCalculationForm;
  engineType: "bayesian" | "frequentist";
}) => {
  const error = form.watch("metricValuesData.error");

  const [metricsEditable, setMetricsEditable] = useState<boolean>(!!error);

  return (
    <Flex direction="column" gap="4">
      <Box>
        Metric values below pre-filled from experiment:{" "}
        <strong>{form.getValues("metricValuesData.sourceName")}.</strong>{" "}
        <ResetText
          form={form}
          metricsEditable={metricsEditable}
          setMetricsEditable={setMetricsEditable}
        />
      </Box>
      {error ? (
        <Callout status="error">
          Error populating data: Try a different population and/or metric or
          enter values manually.
          <br />
          {error}
        </Callout>
      ) : null}
      <DataInput
        form={form}
        engineType={engineType}
        metricsEditable={metricsEditable}
      />
    </Flex>
  );
};

export const SetParamsStep = ({
  form,
  engineType,
}: {
  form: PowerCalculationForm;
  engineType: "bayesian" | "frequentist";
}) => {
  const metricValuesSource = form.watch("metricValuesData.source");

  let inputModal: JSX.Element | null = null;
  switch (metricValuesSource) {
    case "segment":
    case "factTable":
      inputModal = (
        <PopulationDataQueryInput form={form} engineType={engineType} />
      );
      break;
    case "experiment":
      inputModal = <ExperimentDataInput form={form} engineType={engineType} />;
      break;
    case "manual":
      inputModal = (
        <DataInput form={form} engineType={engineType} metricsEditable={true} />
      );
      break;
    case undefined:
      break;
  }
  return inputModal;
};
