import { OrganizationSettings } from "shared/types/organization";
import { PiUploadSimple } from "react-icons/pi";
import { useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { load, dump, YAMLException } from "js-yaml";
import { DataSourceInterfaceWithParams } from "shared/types/datasource";
import { isSecretDatasourceParamKey } from "shared/util";
import cloneDeep from "lodash/cloneDeep";
import {
  MetricCappingSettings,
  MetricWindowSettings,
} from "shared/types/fact-table";
import {
  DEFAULT_METRIC_WINDOW_DELAY_HOURS,
  DEFAULT_METRIC_WINDOW_HOURS,
} from "shared/constants";
import { MetricInterface } from "shared/types/metric";
import { useAuth } from "@/services/auth";
import { useConfigJson } from "@/services/config";
import { useDefinitions } from "@/services/DefinitionsContext";
import useApi from "@/hooks/useApi";
import Button from "@/ui/Button";
import CodeTextArea from "@/components/Forms/CodeTextArea";
import ModalPaged from "@/ui/Modal/Patterns/ModalPaged";
import Text from "@/ui/Text";
import SegmentedControl from "@/ui/SegmentedControl";
import LazyDiffViewer from "@/components/AuditHistoryExplorer/LazyDiffViewer";
import { COMPACT_DIFF_STYLES } from "@/components/AuditHistoryExplorer/CompareAuditEventsUtils";
import UploadConfigYml from "./UploadConfigYml";

// Both pages fill a full-height modal: 85vh less its header, steps and footer.
const PAGE_HEIGHT = "calc(85vh - 232px)";
const FRAME = "var(--gray-5)";
// Collapsed table borders don't move with a sticky cell, so the header's lines
// are shadows. The table tucks 1px under the frame, which hides the top line
// until the header sticks.
const HEADER_LINES = `inset 0 1px 0 ${FRAME}, inset 0 -1px 0 ${FRAME}`;
const DIFF_STYLES = {
  ...COMPACT_DIFF_STYLES,
  diffContainer: { ...COMPACT_DIFF_STYLES.diffContainer, marginTop: -1 },
  titleBlock: {
    ...COMPACT_DIFF_STYLES.titleBlock,
    position: "sticky" as const,
    top: 0,
    zIndex: 1,
    border: "none",
    boxShadow: HEADER_LINES,
    ":last-child": { borderLeft: "none" },
    ":last-child:not(:first-child)": {
      boxShadow: `${HEADER_LINES}, inset 1px 0 0 ${FRAME}`,
    },
  },
};

function sanitizeSecrets(d: DataSourceInterfaceWithParams) {
  if (!d || !d.params) return;
  Object.keys(d.params).forEach((p) => {
    if (isSecretDatasourceParamKey(p)) {
      d.params[p] = "********";
    }
  });
}

export default function RestoreConfigYamlButton({
  settings = {},
  mutate,
}: {
  settings?: OrganizationSettings;
  mutate: () => void;
}) {
  const { datasources, dimensions, mutateDefinitions, segments } =
    useDefinitions();

  // Definitions only contain slimmed metrics (no sql, etc.), so fetch the
  // full versions for the import diff. /metrics excludes archived metrics by
  // default, matching the old definitions-based behavior.
  const { data: metricsData } = useApi<{ metrics: MetricInterface[] }>(
    "/metrics",
  );
  const metrics = metricsData?.metrics;

  const [open, setOpen] = useState(false);
  const [parsed, setParsed] = useState<object | null>(null);
  const [diff, setDiff] = useState<{ a: string; b: string } | null>(null);
  const [diffLayout, setDiffLayout] = useState<"unified" | "split">("unified");

  const { apiCall } = useAuth();

  const [yaml, setYaml] = useState("");

  const config = useConfigJson({
    datasources,
    metrics: metrics || [],
    dimensions,
    settings,
    segments,
  });

  function parseConfig(json) {
    try {
      // Only include relevant objects in original value
      // Merge original value to new value to backfill missing properties
      const origConfig = cloneDeep(config);
      const newConfig = cloneDeep(json);

      if (origConfig.datasources) {
        Object.keys(origConfig.datasources).forEach((k) => {
          if (!newConfig?.datasources?.[k]) {
            // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
            delete origConfig.datasources[k];
          } else {
            // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
            const o = origConfig.datasources[k];
            const n = newConfig.datasources[k];

            newConfig.datasources[k] = {
              ...o,
              ...n,
              settings: {
                ...o.settings,
                ...n.settings,
              },
              params: {
                ...o.params,
                ...n.params,
              },
            };
          }
        });
      }
      if (origConfig.metrics) {
        Object.keys(origConfig.metrics).forEach((k) => {
          if (!newConfig?.metrics?.[k]) {
            // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
            delete origConfig.metrics[k];
          } else {
            // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
            const o = origConfig.metrics[k];
            const n = newConfig.metrics[k];

            // Error for deprecated fields
            if (n.cap) {
              throw new Error(
                `Metric "${k}" uses the deprecated cap field. Use cappingSettings with type: absolute and value: ${n.cap} instead`,
              );
            }
            // backwards compatibility for settings
            if ((n.capping || n.capValue) && n.cappingSettings === undefined) {
              const cappingSetting: MetricCappingSettings = {
                type: n.capping ?? "absolute",
                value: n.capValue ?? 0,
              };
              n.cappingSettings = cappingSetting;
              delete n.capping;
              delete n.capValue;
            }
            if (
              (n.conversionDelayHours || n.conversionWindowHours) &&
              n.windowSettings === undefined
            ) {
              const windowSetting: MetricWindowSettings = {
                type: "conversion",
                delayValue:
                  n.conversionDelayHours ?? DEFAULT_METRIC_WINDOW_DELAY_HOURS,
                delayUnit: "hours",
                windowValue:
                  n.conversionWindowHours ?? DEFAULT_METRIC_WINDOW_HOURS,
                windowUnit: "hours",
              };
              n.windowSettings = windowSetting;
              delete n.conversionWindowDelay;
              delete n.conversionDelayHours;
            } else if (n.windowSettings.delayValue === undefined) {
              const windowSettings: MetricWindowSettings = {
                ...n.windowSettings,
                delayValue: n.windowSettings.delayHours ?? 0,
                delayUnit: n.windowSettings.delayUnit ?? "hours",
              };
              n.windowSettings = windowSettings;
              delete n.windowSettings.delayHours;
            }
            if (n.userIdType || n.anonymousIdType) {
              throw new Error(
                `Metric "${k}" uses the deprecated userIdType or anonymousIdType fields. Use userIdTypes instead`,
              );
            }
            newConfig.metrics[k] = {
              ...o,
              ...n,
            };
          }
        });
      }
      if (origConfig.dimensions) {
        Object.keys(origConfig.dimensions).forEach((k) => {
          if (!newConfig?.dimensions?.[k]) {
            // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
            delete origConfig.dimensions[k];
          } else {
            // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
            const o = origConfig.dimensions[k];
            const n = newConfig.dimensions[k];

            newConfig.dimensions[k] = {
              ...o,
              ...n,
            };
          }
        });
      }

      if (origConfig.segments) {
        Object.keys(origConfig.segments).forEach((k) => {
          if (!newConfig?.segments?.[k]) {
            // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
            delete origConfig.segments[k];
          } else {
            // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
            const o = origConfig.segments[k];
            const n = newConfig.segments[k];

            newConfig.segments[k] = {
              ...o,
              ...n,
            };
          }
        });
      }

      // Mask secrets in datasource settings
      if (origConfig.datasources) {
        Object.keys(origConfig.datasources).forEach((k) => {
          sanitizeSecrets(
            // @ts-expect-error TS(2532) If you come across this, please fix it!: Object is possibly 'undefined'.
            origConfig.datasources[k] as DataSourceInterfaceWithParams,
          );
        });
      }
      if (newConfig.datasources) {
        Object.keys(newConfig.datasources).forEach((k) => {
          sanitizeSecrets(newConfig.datasources[k]);
        });
      }

      setDiff({
        a: dump(origConfig, { skipInvalid: true }),
        b: dump(newConfig, { skipInvalid: true }),
      });
    } catch (e) {
      console.error(e);
      throw e;
    }
  }

  const fileTitle = (
    <Flex align="center" justify="between" gap="3">
      config.yml
      <SegmentedControl
        aria-label="Diff layout"
        size="sm"
        value={diffLayout}
        setValue={setDiffLayout}
        options={[
          { value: "unified", label: "Unified" },
          { value: "split", label: "Split" },
        ]}
      />
    </Flex>
  );

  if (!metricsData) {
    return (
      <Button disabled loading icon={<PiUploadSimple />}>
        Import config.yml
      </Button>
    );
  }

  return (
    <div>
      {open && (
        <ModalPaged
          open={true}
          trackingEventModalType="import-settings-config-yaml"
          close={() => setOpen(false)}
          header="Import from config.yml"
          submit={async () => {
            if (!parsed) {
              throw new Error("Empty config.yml file");
            }
            await apiCall(`/organization/config/import`, {
              method: "POST",
              body: JSON.stringify({
                contents: JSON.stringify(parsed),
              }),
            });
            mutateDefinitions();
            mutate();
          }}
          size="lg"
          cta="Confirm and Import"
          pages={[
            {
              id: "select-file",
              label: "Select File",
              blocked: yaml.trim() ? false : "Upload or paste a config.yml",
              onNext: () => {
                let json: unknown;
                try {
                  json = load(yaml);
                } catch (e) {
                  if (!(e instanceof YAMLException)) throw e;
                  // Untyped in @types/js-yaml; the editor marks the line too.
                  const { reason, mark } = e as YAMLException & {
                    reason?: string;
                    mark?: { line: number };
                  };
                  throw new Error(
                    mark ? `Line ${mark.line + 1}: ${reason}` : e.message,
                  );
                }

                if (!json || typeof json !== "object") {
                  throw new Error("Could not parse the YAML into an object");
                }
                setParsed(json);
                parseConfig(json);
              },
              content: (
                <Flex direction="column" gap="3" height={PAGE_HEIGHT}>
                  <div>
                    <UploadConfigYml setContent={setYaml} />
                  </div>
                  <CodeTextArea
                    language="yml"
                    label="Or paste config.yml"
                    value={yaml}
                    setValue={setYaml}
                    fullHeight
                    containerStyle={{
                      display: "flex",
                      flexDirection: "column",
                      flex: 1,
                      minHeight: 0,
                      marginBottom: 0,
                    }}
                    showCopyButton
                    showFullscreenButton
                    slimGutter
                    matchValueDisplay
                    autoFocus
                  />
                </Flex>
              ),
            },
            {
              id: "review-and-confirm",
              label: "Review and Confirm",
              size: diffLayout === "split" ? "xl" : undefined,
              content: (
                <Box minHeight={PAGE_HEIGHT}>
                  {diff && diff.a !== diff.b ? (
                    <Box
                      style={{
                        border: `1px solid ${FRAME}`,
                        borderRadius: "var(--radius-2)",
                        overflow: "clip",
                      }}
                    >
                      <LazyDiffViewer
                        oldValue={diff.a}
                        newValue={diff.b}
                        splitView={diffLayout === "split"}
                        leftTitle={
                          diffLayout === "split"
                            ? "Current settings"
                            : fileTitle
                        }
                        rightTitle={
                          diffLayout === "split" ? fileTitle : undefined
                        }
                        styles={DIFF_STYLES}
                      />
                    </Box>
                  ) : (
                    <Text color="text-mid">
                      This config.yml matches your current settings
                    </Text>
                  )}
                </Box>
              ),
            },
          ]}
        />
      )}
      <Button
        variant="outline"
        icon={<PiUploadSimple />}
        onClick={() => {
          setYaml("");
          setParsed(null);
          setOpen(true);
        }}
      >
        Import config.yml
      </Button>
    </div>
  );
}
