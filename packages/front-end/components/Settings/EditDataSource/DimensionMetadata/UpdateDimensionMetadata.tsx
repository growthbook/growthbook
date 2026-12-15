import React, { FC, useState } from "react";
import { ExposureQuery } from "shared/types/datasource";
import { DimensionSlicesInterface } from "shared/types/dimension";
import { Flex } from "@radix-ui/themes";
import useApi from "@/hooks/useApi";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import Text from "@/ui/Text";
import {
  CustomDimensionMetadata,
  DimensionSlicesRunner,
} from "@/components/Settings/EditDataSource/DimensionMetadata/DimensionSlicesRunner";

type UpdateDimensionMetadataModalProps = {
  exposureQuery: Pick<
    ExposureQuery,
    "id" | "dimensions" | "dimensionMetadata" | "dimensionSlicesId"
  >;
  datasourceId: string;
  close: () => void;
  onSave: (
    customDimensionMetadata: CustomDimensionMetadata[],
    dimensionSlices?: DimensionSlicesInterface,
  ) => Promise<void>;
};

export const UpdateDimensionMetadataModal: FC<
  UpdateDimensionMetadataModalProps
> = ({ exposureQuery, datasourceId, close, onSave }) => {
  const [dimensionSlicesId, setDimensionSlicesId] = useState<
    string | undefined
  >(exposureQuery.dimensionSlicesId);
  const { data, mutate: mutateDimensionSlices } = useApi<{
    dimensionSlices: DimensionSlicesInterface;
  }>(`/dimension-slices/${dimensionSlicesId}`, {
    shouldRun: () => !!dimensionSlicesId,
  });
  const dimensionSlices = data?.dimensionSlices;

  // track custom slices + priority locally
  const [customDimensionMetadata, setCustomDimensionMetadata] = useState<
    CustomDimensionMetadata[]
  >(
    exposureQuery.dimensions?.map((d, i) => {
      const existingMetadata = exposureQuery.dimensionMetadata?.find(
        (m) => m.dimension === d,
      );
      return {
        dimension: d,
        customSlicesArray: existingMetadata?.customSlices
          ? existingMetadata.specifiedSlices
          : undefined,
        priority: i + 1,
      };
    }) ?? [],
  );

  if (!exposureQuery) {
    console.error(
      "ImplementationError: exposureQuery is required for Edit mode",
    );
    return null;
  }

  return (
    <>
      <ModalStandard
        trackingEventModalType=""
        open={true}
        close={close}
        cta="Save Dimension Values"
        submit={async () => {
          await onSave(customDimensionMetadata, dimensionSlices);
          close();
        }}
        size="lg"
        header={"Configure Experiment Dimensions"}
      >
        <Flex direction="column" gap="4">
          <Flex direction="column" gap="2">
            <Text as="p" color="text-mid" mb="0">
              Extra columns in the Experiment Assignment Query that results can
              be broken down by, without extra joins
            </Text>
            <Text as="p" color="text-mid" mb="0">
              Setting each dimension&apos;s values here keeps that analysis
              consistent and fast
            </Text>
          </Flex>
          <DimensionSlicesRunner
            exposureQueryId={exposureQuery.id}
            datasourceId={datasourceId}
            customDimensionMetadata={customDimensionMetadata}
            setCustomDimensionMetadata={setCustomDimensionMetadata}
            dimensionSlices={dimensionSlices}
            mutateDimensionSlices={mutateDimensionSlices}
            setDimensionSlicesId={setDimensionSlicesId}
          />
        </Flex>
      </ModalStandard>
    </>
  );
};
