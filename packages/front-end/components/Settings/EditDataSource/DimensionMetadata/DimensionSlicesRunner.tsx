import React, { FC, useState } from "react";
import { abbreviateAgo, datetime } from "shared/dates";
import { DimensionSlicesInterface } from "shared/types/dimension";
import { BsGear } from "react-icons/bs";
import { useForm } from "react-hook-form";
import { Box, Card, Flex, Text } from "@radix-ui/themes";
import { PiInfo } from "react-icons/pi";
import { useGrowthBook } from "@growthbook/growthbook-react";
import { QueryStatus } from "shared/types/query";
import RunQueriesButton, {
  getQueryStatus,
} from "@/components/Queries/RunQueriesButton";
import ViewAsyncQueriesButton from "@/components/Queries/ViewAsyncQueriesButton";
import Field from "@/components/Forms/Field";
import MultiSelectField from "@/ui/MultiSelectField";
import Tooltip from "@/ui/Tooltip";
import Heading from "@/ui/Heading";
import { IdentifierCode } from "@/components/Experiment/AssignmentQueryFields";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import useMediaQuery from "@/hooks/useMediaQuery";
import { PHONE_QUERY } from "@/components/Layout/constants";
import SelectField from "@/components/Forms/SelectField";
import Link from "@/ui/Link";
import { useAuth } from "@/services/auth";
import Callout from "@/ui/Callout";

const valueChipStyle = {
  whiteSpace: "nowrap",
  border: "1px solid var(--gray-a5)",
  borderRadius: "var(--radius-2)",
  padding: "0 6px",
} as const;

const smallPercentFormatter = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 0,
});

export type CustomDimensionMetadata = {
  dimension: string;
  customSlicesArray?: string[];
  priority: number;
};

type DimensionSlicesRunnerProps = {
  exposureQueryId: string;
  datasourceId: string;
  customDimensionMetadata: CustomDimensionMetadata[];
  setCustomDimensionMetadata: (
    customDimensionMetadata: CustomDimensionMetadata[],
  ) => void;
  dimensionSlices?: DimensionSlicesInterface;
  mutateDimensionSlices: () => void;
  setDimensionSlicesId: (dimensionSlicesId: string) => void;
};

export const DimensionSlicesRunner: FC<DimensionSlicesRunnerProps> = ({
  exposureQueryId,
  datasourceId,
  customDimensionMetadata,
  setCustomDimensionMetadata,
  dimensionSlices,
  mutateDimensionSlices,
  setDimensionSlicesId,
}) => {
  const { apiCall } = useAuth();
  const [error, setError] = useState<string>("");
  const [openLookbackField, setOpenLookbackField] = useState<boolean>(false);
  const form = useForm({
    defaultValues: {
      lookbackDays: 30,
    },
  });

  const { status } = getQueryStatus(
    dimensionSlices?.queries ?? [],
    dimensionSlices?.error ?? "",
  );

  const asyncQueriesButton = dimensionSlices?.queries ? (
    <ViewAsyncQueriesButton
      queries={
        dimensionSlices.queries?.length > 0
          ? dimensionSlices.queries.map((q) => q.query)
          : []
      }
      error={dimensionSlices.error}
      inline={true}
      status={status}
    />
  ) : null;

  const refreshDimensionSlices = async () => {
    apiCall<{
      dimensionSlices: DimensionSlicesInterface;
    }>("/dimension-slices", {
      method: "POST",
      body: JSON.stringify({
        dataSourceId: datasourceId,
        queryId: exposureQueryId,
        lookbackDays: form.watch("lookbackDays"),
      }),
    })
      .then((res) => {
        setDimensionSlicesId(res.dimensionSlices.id);
      })
      .catch((e) => {
        console.error(e.message);
      });
  };

  const lookbackField = openLookbackField ? (
    <div className="d-inline-flex align-items-center mt-1">
      <label className="mb-0 mr-2 small">Days to look back</label>
      <Field
        size="legacy"
        type="number"
        style={{ width: 70 }}
        {...form.register("lookbackDays", {
          valueAsNumber: true,
          min: 1,
        })}
      />
    </div>
  ) : (
    <span className="mt-1 small">
      <a
        role="button"
        className="a"
        onClick={(e) => {
          e.preventDefault();
          setOpenLookbackField(!openLookbackField);
        }}
      >
        <BsGear />
      </a>{" "}
      {form.getValues("lookbackDays")} days to look back
    </span>
  );

  const ErrorBox = (
    <>
      {(status === "failed" || error !== "") && dimensionSlices ? (
        <Callout status="error" mt="2">
          <Flex direction="column" gap="1">
            <Box>
              <strong>Error updating data</strong>
              {error ? `: ${error}` : null}
            </Box>
            <Box>{lookbackField}</Box>
            <Box>{asyncQueriesButton}</Box>
          </Flex>
        </Callout>
      ) : null}
      {status === "succeeded" && dimensionSlices?.results.length === 0 ? (
        <Callout status="warning" mt="2">
          <p className="mb-0">
            <strong>
              No experiment assignment rows found in data source.
            </strong>{" "}
          </p>{" "}
          <p className="mb-0">
            Ensure that your Experiment Assignment Query is correctly specified
            or increase the lookback window.
          </p>
          {lookbackField}
          {asyncQueriesButton}
        </Callout>
      ) : null}
    </>
  );

  return (
    <>
      <Box>
        <Flex direction="row" gap="1" mb="2" justify="end">
          <RefreshData
            dimensionSlices={dimensionSlices}
            refreshDimensionSlices={refreshDimensionSlices}
            mutate={mutateDimensionSlices}
            setError={setError}
          />
        </Flex>
        {ErrorBox ? (
          <Flex direction="column" gap="1" mt="2">
            {ErrorBox}
          </Flex>
        ) : null}
        <DimensionSlicesResults
          customDimensionMetadata={customDimensionMetadata}
          setCustomDimensionMetadata={setCustomDimensionMetadata}
          status={status}
          dimensionSlices={dimensionSlices}
        />
      </Box>
    </>
  );
};

const RefreshData = ({
  dimensionSlices,
  refreshDimensionSlices,
  mutate,
  setError,
}: {
  dimensionSlices: DimensionSlicesInterface | undefined;
  refreshDimensionSlices: () => Promise<void>;
  mutate: () => void;
  setError: (error: string) => void;
}) => {
  return (
    <Flex align="center" justify="end" wrap="wrap-reverse" gapX="3" gapY="1">
      {dimensionSlices?.runStarted ? (
        <Tooltip
          content={`Last update: ${datetime(dimensionSlices.runStarted)}`}
        >
          <Text
            size="1"
            style={{ color: "var(--color-text-mid)", whiteSpace: "nowrap" }}
          >
            Updated {abbreviateAgo(dimensionSlices.runStarted)}
          </Text>
        </Tooltip>
      ) : null}
      <Flex
        direction="row"
        gap="1"
        flexShrink="0"
        style={{ whiteSpace: "nowrap" }}
      >
        <RunQueriesButton
          radixVariant="soft"
          cta={`${dimensionSlices ? "Refresh" : "Query"} Traffic Data`}
          icon={dimensionSlices ? "refresh" : "run"}
          mutate={mutate}
          model={dimensionSlices ?? { queries: [], runStarted: undefined }}
          cancelEndpoint={`/dimension-slices/${dimensionSlices?.id}/cancel`}
          onSubmit={async () => {
            try {
              setError("");
              await refreshDimensionSlices();
            } catch (e) {
              setError(e.message);
              console.error(e);
            }
          }}
        />
      </Flex>
    </Flex>
  );
};

export const DimensionSlicesResults: FC<{
  customDimensionMetadata: CustomDimensionMetadata[];
  setCustomDimensionMetadata: (
    customDimensionMetadata: CustomDimensionMetadata[],
  ) => void;
  dimensionSlices?: DimensionSlicesInterface;
  status: QueryStatus;
}> = ({
  customDimensionMetadata,
  setCustomDimensionMetadata,
  dimensionSlices,
  status,
}) => {
  const growthbook = useGrowthBook();

  const updateCustomSelectedSlices = (dimension: string, values: string[]) => {
    const newCustomDimensionMetadata: CustomDimensionMetadata[] = [];
    customDimensionMetadata.forEach((v) => {
      if (v.dimension === dimension) {
        newCustomDimensionMetadata.push({
          dimension,
          customSlicesArray: values,
          priority: v.priority,
        });
      } else {
        newCustomDimensionMetadata.push(v);
      }
    });
    setCustomDimensionMetadata(newCustomDimensionMetadata);
  };

  const updatePriority = (dimension: string, priority: number) => {
    const oldPriority = customDimensionMetadata.find(
      (v) => v.dimension === dimension,
    )?.priority;

    const newCustomDimensionMetadata: CustomDimensionMetadata[] = [];
    customDimensionMetadata.forEach((v) => {
      if (v.dimension === dimension) {
        newCustomDimensionMetadata.push({
          dimension,
          customSlicesArray: v.customSlicesArray,
          priority: priority,
        });
      } else if (v.priority >= priority && v.priority < (oldPriority ?? 0)) {
        newCustomDimensionMetadata.push({
          ...v,
          priority: v.priority + 1,
        });
      } else if (v.priority > (oldPriority ?? 0) && v.priority <= priority) {
        newCustomDimensionMetadata.push({
          ...v,
          priority: v.priority - 1,
        });
      } else {
        newCustomDimensionMetadata.push(v);
      }
    });
    setCustomDimensionMetadata(newCustomDimensionMetadata);
  };

  const toggleCustomDimension = (dimension: string) => {
    const trafficValues =
      dimensionSlices?.results
        .find((d) => d.dimension === dimension)
        ?.dimensionSlices.map((s) => s.name) || [];

    const newMetadata = customDimensionMetadata.map((v) => {
      if (v.dimension === dimension) {
        return {
          dimension,
          customSlicesArray:
            v.customSlicesArray === undefined ? trafficValues : undefined,
          priority: v.priority,
        };
      }

      return v;
    });

    setCustomDimensionMetadata(newMetadata);
  };

  const isPhone = useMediaQuery(PHONE_QUERY);
  const showPriority = growthbook.isOn("pre-computed-dimensions");
  const infoTip = (content: string) => (
    <Tooltip content={content}>
      <span
        style={{
          display: "inline-flex",
          verticalAlign: "middle",
          marginLeft: 4,
        }}
      >
        <PiInfo />
      </span>
    </Tooltip>
  );
  const valuesTip = infoTip(
    "Dimension values are the levels of a dimension used for pre-computed dimension analysis (currently only used on the Experiment Health Tab). Values not in this list are grouped into the '__Other__' bucket.",
  );
  const priorityTip = infoTip(
    "Higher priority dimensions are used first when choosing which dimensions to pre-compute for fast slicing and dicing.",
  );

  const rows = customDimensionMetadata.map((metadata) => {
    const result = dimensionSlices?.results.find(
      (d) => d.dimension === metadata.dimension,
    );
    const totalPercent =
      result?.dimensionSlices.reduce((sum, d) => sum + d.percent, 0) ?? 0;
    const traffic = result ? (
      <Flex wrap="wrap" gap="1">
        {result.dimensionSlices.map((d) => (
          <Text key={d.name} style={valueChipStyle}>
            <IdentifierCode>{d.name}</IdentifierCode>{" "}
            <Text color="gray">
              {smallPercentFormatter.format(d.percent / 100)}
            </Text>
          </Text>
        ))}
        <Text color="gray" style={valueChipStyle}>
          <IdentifierCode>__Other__</IdentifierCode>{" "}
          {smallPercentFormatter.format(Math.max(0, 100 - totalPercent) / 100)}
        </Text>
      </Flex>
    ) : (
      <Text color="gray">
        {status === "running"
          ? "Updating data"
          : status === "succeeded" && dimensionSlices?.results?.length === 0
            ? "No data found"
            : "Run dimension slices query to populate"}
      </Text>
    );
    const toggle = () => toggleCustomDimension(metadata.dimension);
    const values = metadata.customSlicesArray ? (
      <Flex direction="column" gap="1" align="start" width="100%">
        <Box width="100%">
          <MultiSelectField
            legacyHeight
            value={metadata.customSlicesArray}
            onChange={(v) => updateCustomSelectedSlices(metadata.dimension, v)}
            options={(result?.dimensionSlices.map((d) => d.name) ?? [])
              .concat(metadata.customSlicesArray)
              .map((v) => ({ value: v, label: v }))}
            max={20}
            placeholder="Select dimension values..."
            creatable={true}
            closeMenuOnSelect={false}
          />
        </Box>
        {metadata.customSlicesArray.length === 20 ? (
          <Text color="gray">20 values max</Text>
        ) : null}
        <Link onClick={toggle}>Use traffic values</Link>
      </Flex>
    ) : (
      <Flex direction="column" gap="1" align="start">
        <Text>Using values found in traffic</Text>
        <Link onClick={toggle}>Customize values</Link>
      </Flex>
    );
    const priority = showPriority ? (
      <SelectField
        size="legacy"
        value={metadata.priority?.toString() ?? "0"}
        onChange={(value) =>
          updatePriority(metadata.dimension, parseInt(value))
        }
        options={customDimensionMetadata.map((_, i) => ({
          value: (i + 1).toString(),
          label: (i + 1).toString(),
        }))}
      />
    ) : null;
    return { dimension: metadata.dimension, traffic, values, priority };
  });

  if (isPhone) {
    return (
      <Flex direction="column" gap="3">
        {rows.map((r) => (
          <Card key={r.dimension}>
            <Flex direction="column" gap="3">
              <Heading as="h4" size="sm" mb="0">
                {r.dimension}
              </Heading>
              <Box>
                <Text as="div" size="2" weight="medium" mb="1">
                  Traffic share
                </Text>
                {r.traffic}
              </Box>
              <Box>
                <Text as="div" size="2" weight="medium" mb="1">
                  Values
                  {valuesTip}
                </Text>
                {r.values}
              </Box>
              {r.priority ? (
                <Box>
                  <Text as="div" size="2" weight="medium" mb="1">
                    Priority
                    {priorityTip}
                  </Text>
                  {r.priority}
                </Box>
              ) : null}
            </Flex>
          </Card>
        ))}
      </Flex>
    );
  }

  return (
    <Table variant="list" stickyHeader={false}>
      <TableHeader>
        <TableRow>
          <TableColumnHeader>Dimension</TableColumnHeader>
          <TableColumnHeader>Traffic share</TableColumnHeader>
          <TableColumnHeader style={{ width: "40%" }}>
            Values
            {valuesTip}
          </TableColumnHeader>
          {showPriority ? (
            <TableColumnHeader style={{ width: 100 }}>
              Priority
              {priorityTip}
            </TableColumnHeader>
          ) : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.dimension} align="start">
            <TableCell>{r.dimension}</TableCell>
            <TableCell>{r.traffic}</TableCell>
            <TableCell>{r.values}</TableCell>
            {showPriority ? <TableCell>{r.priority}</TableCell> : null}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
};
