import React, {
  FC,
  Fragment,
  ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  ArchetypeAttributeValues,
  ArchetypeInterface,
} from "shared/types/archetype";
import { FeatureInterface, FeatureTestResult } from "shared/types/feature";
import { featureHasEnvironment } from "shared/util";
import { FaChevronRight, FaInfoCircle } from "react-icons/fa";
import { Box, Flex } from "@radix-ui/themes";
import Link from "@/ui/Link";
import Callout from "@/ui/Callout";
import { useEnvironments } from "@/services/features";
import { useSearch } from "@/services/search";
import { useFeatureMetaInfo } from "@/hooks/useFeatureMetaInfo";
import { useAuth } from "@/services/auth";
import TagsFilter, {
  filterByTags,
  useTagsFilter,
} from "@/components/Tags/TagsFilter";
import SelectField from "@/components/Forms/SelectField";
import Field from "@/components/Forms/Field";
import SortedTags from "@/components/Tags/SortedTags";
import { ArchetypeValueDisplay } from "@/components/Features/ValueDisplay";
import ArchetypeDetailsToggle from "@/components/Archetype/ArchetypeDetailsToggle";
import Pagination from "@/components/Pagination";
import LoadingOverlay from "@/components/LoadingOverlay";
import SimulateFeatureModal from "@/components/Archetype/SimulateFeatureModal";
import usePermissionsUtil from "@/hooks/usePermissionsUtils";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import MinSDKVersionsList from "@/components/Features/MinSDKVersionsList";
import { useDefinitions } from "@/services/DefinitionsContext";
import Button from "@/ui/Button";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
  TableViewportCell,
} from "@/ui/Table";
import { useUser } from "@/services/UserContext";
import PremiumEmptyState from "@/components/PremiumEmptyState";

export const SimulateFeatureValues: FC<{
  archetypes: ArchetypeInterface[];
}> = ({ archetypes }) => {
  const NUM_PER_PAGE = 20;
  const maxEnvironments = 3;

  const [currentPage, setCurrentPage] = useState(1);
  const [editAttributesModalOpen, setEditAttributesModalOpen] = useState(false);
  const [attributes, setAttributes] = useState<ArchetypeAttributeValues>({});
  const [archetype, setArchetype] = useState("");
  const [openWarning, setOpenWarning] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [featureResults, setFeatureResults] = useState<
    {
      [key: string]: FeatureTestResult;
    }[]
  >([]);
  const [featureResultsMap, setFeatureResultsMap] = useState<
    Map<string, FeatureTestResult>
  >(new Map());
  const [evaluatedAttributes, setEvaluatedAttributes] =
    useState<ArchetypeAttributeValues>({});
  const [evaluatedFeatures, setEvaluatedFeatures] = useState<string[]>([]);
  const environments = useEnvironments();
  const showAllEnv = environments.length <= maxEnvironments;
  const [selectedEnvironment, setSelectedEnvironment] = useState<string>(
    showAllEnv ? "all" : environments[0].id,
  );
  const [evaluatedEnvironment, setEvaluatedEnvironment] =
    useState(selectedEnvironment);
  const { apiCall } = useAuth();

  const { project } = useDefinitions();
  const { features: allFeatures, loading } = useFeatureMetaInfo({ project });

  const tagsFilter = useTagsFilter("features");
  const permissionsUtil = usePermissionsUtil();
  const canCreate = permissionsUtil.canCreateArchetype({ projects: [project] });
  const { hasCommercialFeature, getOwnerDisplay } = useUser();
  const hasSimulateFeature = hasCommercialFeature("simulate");

  const { searchInputProps, items, SortableTableColumnHeader } = useSearch({
    items: allFeatures.filter((f) => !f.archived),
    searchFields: ["id^3", "description"],
    localStorageKey: "simulate-features",
    defaultSortField: "id",
    filterResults: (items) => filterByTags(items, tagsFilter.tags),
    searchTermFilters: {
      is: (item) => [item.valueType ?? ""],
      tag: (item) => item.tags,
      project: (item) => [item.project ?? ""],
      owner: (item) => [item.owner, getOwnerDisplay(item.owner)],
    },
  });

  const envFilteredItems = useMemo(() => {
    if (selectedEnvironment === "all") return items;
    const env = environments.find((e) => e.id === selectedEnvironment);
    if (!env) return items;
    return items.filter((f) =>
      featureHasEnvironment(f as unknown as FeatureInterface, env),
    );
  }, [items, environments, selectedEnvironment]);

  const featureItems = useMemo(() => {
    const start = (currentPage - 1) * NUM_PER_PAGE;
    const end = start + NUM_PER_PAGE;
    return envFilteredItems.slice(start, end);
  }, [envFilteredItems, currentPage]);

  // refresh the results of the assignment of features for the attributes set
  const refreshResults = useCallback(() => {
    // only refresh if the attributes, features, or environment have changed
    if (
      evaluatedEnvironment !== selectedEnvironment ||
      JSON.stringify(attributes) !== JSON.stringify(evaluatedAttributes) ||
      JSON.stringify(evaluatedFeatures) !==
        JSON.stringify(featureItems.map((f) => f.id))
    ) {
      apiCall<{
        results: { [key: string]: FeatureTestResult }[];
      }>(`/features/eval`, {
        method: "POST",
        body: JSON.stringify({
          attributes: attributes,
          featureIds: featureItems.map((f) => f.id),
          environment: selectedEnvironment === "all" ? "" : selectedEnvironment,
        }),
      })
        .then((data) => {
          if (data && data.results) {
            setFeatureResults(data.results);
            const featureResultsMap = new Map<string, FeatureTestResult>();
            data.results.forEach((r) => {
              Object.keys(r).forEach((featureId) => {
                featureResultsMap.set(
                  featureId + r[featureId].env,
                  r[featureId],
                );
              });
            });
            setFeatureResultsMap(featureResultsMap);
            // keep track of what we evaluated so we don't have to do it again.
            setEvaluatedAttributes(attributes);
            setEvaluatedFeatures(featureItems.map((f) => f.id));
            setEvaluatedEnvironment(selectedEnvironment);
          }
        })
        .catch((e) => console.error(e));
    }
  }, [
    featureItems,
    attributes,
    evaluatedAttributes,
    evaluatedFeatures,
    apiCall,
    selectedEnvironment,
    evaluatedEnvironment,
  ]);

  useEffect(() => {
    refreshResults();
  }, [featureItems, currentPage, refreshResults, selectedEnvironment]);

  const archetypeMap = new Map<string, ArchetypeInterface>();
  if (archetypes) {
    archetypes.forEach((a) => {
      archetypeMap.set(a.id, a);
    });
  }

  if (loading) {
    return <LoadingOverlay />;
  }
  if (!environments || environments.length === 0) {
    return <div>No environments added</div>;
  }
  let attributeText = (
    <>
      Click <strong>Set Attributes</strong> to select an Archetype or manually
      enter attribute values to see simulated feature results.
    </>
  );
  let attributeNodes: ReactNode[] = [];
  if (attributes && Object.keys(attributes).length > 0) {
    attributeText = archetype ? (
      <>
        Showing feature results for archetype{" "}
        <strong>{archetypeMap.get(archetype)?.name ?? "?"}</strong>:
      </>
    ) : (
      <>Showing feature results for users with attributes: </>
    );
    const attrsLength = Object.keys(attributes).length;
    attributeNodes = Object.keys(attributes).map((key, i) => {
      const attrValue = JSON.stringify(attributes[key]);
      return (
        <Fragment key={`attr-${key}-${i}`}>
          <strong>{key}</strong>: <strong>{attrValue}</strong>
          {i === attrsLength - 1 ? "" : i === attrsLength - 2 ? ", and " : ", "}
        </Fragment>
      );
    });
  }

  const showEnvDropdown = true;
  const numColumns = showEnvDropdown ? 3 : environments.length + 2;
  const environmentOptions = [
    ...environments.map((e) => {
      return { label: e.id, value: e.id };
    }),
  ];
  if (showAllEnv) {
    environmentOptions.unshift({ label: "All", value: "all" });
  }

  const featureTableResults = (
    <>
      <div className="mb-3">
        <Callout status="info" mb="5">
          {attributeText} {attributeNodes}
        </Callout>

        <div
          style={{
            opacity: featureResults.length > 0 ? 1 : 0.75,
          }}
        >
          <Flex align="center" gapX="5" gapY="2" mb="4" wrap="wrap">
            <Box flexBasis="300px" flexShrink="1" minWidth="0">
              <Field
                size="legacy"
                placeholder="Search..."
                type="search"
                containerStyle={{ marginBottom: 0 }}
                {...searchInputProps}
              />
            </Box>
            <TagsFilter filter={tagsFilter} items={items} />
            <Flex align="center" gapX="5" gapY="2" ml="auto" wrap="wrap">
              <ArchetypeDetailsToggle
                showDetails={showDetails}
                setShowDetails={setShowDetails}
              />
              {showEnvDropdown && (
                <Flex align="center" gap="2">
                  <Text size="sm" color="text-mid">
                    Environment
                  </Text>
                  <SelectField
                    size="legacy"
                    aria-label="Environment"
                    value={!selectedEnvironment ? "all" : selectedEnvironment}
                    options={environmentOptions}
                    onChange={(e) => {
                      setSelectedEnvironment(e);
                      refreshResults();
                    }}
                    containerStyle={{ marginBottom: 0 }}
                  />
                </Flex>
              )}
            </Flex>
          </Flex>

          <Table variant="list" stickyHeader roundedCorners scrollX>
            <TableHeader>
              <TableRow>
                <SortableTableColumnHeader field="id" style={{ minWidth: 180 }}>
                  Feature
                </SortableTableColumnHeader>
                <SortableTableColumnHeader field="tags">
                  Tags
                </SortableTableColumnHeader>
                {(selectedEnvironment !== "all"
                  ? [selectedEnvironment]
                  : environments.slice(0, maxEnvironments).map((en) => en.id)
                ).map((env) => (
                  <TableColumnHeader
                    key={env + "head"}
                    style={{ minWidth: 130 }}
                  >
                    {env}
                  </TableColumnHeader>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {featureItems.map((feature) => (
                <TableRow key={feature.id + "results"}>
                  <TableCell>
                    <Link href={`/features/${feature.id}`}>{feature.id}</Link>
                  </TableCell>
                  <TableCell>
                    <SortedTags tags={feature?.tags || []} useFlex />
                  </TableCell>
                  {(selectedEnvironment !== "all"
                    ? [selectedEnvironment]
                    : environments.slice(0, maxEnvironments).map((en) => en.id)
                  ).map((env) => {
                    const res = featureResultsMap.get(feature.id + env);
                    return (
                      <TableCell key={feature.id + env + "row"}>
                        {res ? (
                          ArchetypeValueDisplay({
                            result: res,
                            feature,
                            showDetails,
                          })
                        ) : (
                          <Text color="text-low">—</Text>
                        )}
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
              {!envFilteredItems.length && (
                <TableRow>
                  <TableViewportCell colSpan={numColumns}>
                    No matching features
                  </TableViewportCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
          {Math.ceil(envFilteredItems.length / NUM_PER_PAGE) > 1 && (
            <Pagination
              numItemsTotal={envFilteredItems.length}
              currentPage={currentPage}
              perPage={NUM_PER_PAGE}
              onPageChange={(d) => {
                setCurrentPage(d);
              }}
            />
          )}
        </div>
      </div>
      <Callout status="info" mt="5" mb="5">
        <Flex
          align="center"
          gap="3"
          onClick={(e) => {
            e.preventDefault();
            setOpenWarning(!openWarning);
          }}
          style={{ cursor: "pointer" }}
        >
          <Box flexGrow="1">
            These results use the JS SDK, which supports the V2 hashing
            algorithm. If you use one of the older or unsupported SDKs, you may
            want to change the hashing algorithm of the experiment to v1 to
            ensure accurate results. Click for more info.
          </Box>
          <FaChevronRight
            style={{
              transform: `rotate(${openWarning ? "90deg" : "0deg"})`,
            }}
          />
        </Flex>
        {openWarning && (
          <Box mt="3">
            The following SDK versions support V2 hashing:
            <MinSDKVersionsList capability="bucketingV2" />
          </Box>
        )}
      </Callout>
    </>
  );

  if (!hasSimulateFeature) {
    return (
      <div className="mb-3">
        <PremiumEmptyState
          title="Simulate feature/experiment states for Users"
          description=" For any set of attributes or archetype, simulate what feature
              values they have or would receive. Simulation is a premium
              feature."
          commercialFeature="simulate"
          learnMoreLink="https://docs.growthbook.io/features/rules#simulation"
        />
      </div>
    );
  }

  return (
    <>
      {editAttributesModalOpen && (
        <SimulateFeatureModal
          archetype={archetype}
          archetypeMap={archetypeMap}
          attributes={attributes}
          selectedEnvironment={selectedEnvironment}
          close={() => {
            setEditAttributesModalOpen(false);
          }}
          onSubmit={({ archetype, attributes }) => {
            setArchetype(archetype);
            setAttributes(attributes);
            setEditAttributesModalOpen(false);
            refreshResults();
          }}
        />
      )}
      <div>
        <Flex align="center" justify="between" gap="3" mb="3">
          <Heading as="h1" size="xl" mb="0">
            Simulate Features
          </Heading>
          <Button
            onClick={() => {
              setEditAttributesModalOpen(true);
            }}
          >
            {attributes && Object.keys(attributes).length ? "Edit" : "Set"}{" "}
            Attributes
          </Button>
        </Flex>

        {!canCreate ? (
          <PremiumTooltip
            commercialFeature="simulate"
            body={
              <>
                <p className="mb-2 premium">
                  <FaInfoCircle className="mr-1" />
                  This is a premium feature
                </p>
                <p>
                  Simulate features using different user attributes to see which
                  values they would be assigned.
                </p>
              </>
            }
          >
            <div
              className="position-relative"
              style={{ filter: "blur(1.2px)" }}
            >
              {featureTableResults}
              <div
                className=""
                style={{
                  position: "absolute",
                  background: "rgba(255,255,255,0.1)",
                  top: "0",
                  bottom: "0",
                  left: "0",
                  right: "0",
                }}
              ></div>
            </div>
          </PremiumTooltip>
        ) : (
          <>{featureTableResults}</>
        )}
      </div>
    </>
  );
};
