import React, { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { Box, Flex, Grid } from "@radix-ui/themes";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import {
  PresentationInterface,
  PresentationSlide,
  PresentationThemeInterface,
  PresentationTransition,
  PresentationCelebration,
} from "shared/types/presentation";
import { HexColorPicker } from "react-colorful";
import { getValidDate, ago, datetime, date } from "shared/dates";
import { getLatestPhaseVariations } from "shared/experiments";
import { PiWarning } from "react-icons/pi";
import { useAuth } from "@/services/auth";
import { useUser } from "@/services/UserContext";
import useApi from "@/hooks/useApi";
import useOrgSettings from "@/hooks/useOrgSettings";
import { uploadFile } from "@/services/files";
import { getApiHost, hasUploadSupport } from "@/services/env";
import { useSearch } from "@/services/search";
import track from "@/services/track";
import { useExperiments } from "@/hooks/useExperiments";
import AuthorizedImage from "@/components/AuthorizedImage";
import ResultsIndicator from "@/components/Experiment/ResultsIndicator";
import SortedTags from "@/components/Tags/SortedTags";
import Field from "@/components/Forms/Field";
import SelectField from "@/components/Forms/SelectField";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/ui/Tabs";
import { capitalizeFirstLetter } from "@/services/utils";
import Button from "@/ui/Button";
import Text from "@/ui/Text";
import Heading from "@/ui/Heading";
import Badge from "@/ui/Badge";
import Checkbox from "@/ui/Checkbox";
import Tooltip from "@/ui/Tooltip";
import HelperText from "@/ui/HelperText";
import PremiumCallout from "@/ui/PremiumCallout";
import Callout from "@/ui/Callout";
import ModalPaged from "@/ui/Modal/Patterns/ModalPaged";
import Table, {
  TableBody,
  TableCell,
  TableColumnHeader,
  TableHeader,
  TableRow,
} from "@/ui/Table";
import Preview from "./Preview";
import SortableSlideList from "./SortableSlideList";

export const presentationThemes = {
  lblue: {
    title: "Light Blue",
    show: true,
    colors: {
      primary: "#023047", // non heading text
      secondary: "#023047", // heading text
      tertiary: "#cae9ff", // background
      quaternary: "blue", // ?
      quinary: "red", // ?
    },
    fontSizes: {
      h1: "40px",
      h2: "30px",
      header: "64px",
      paragraph: "28px",
      text: "28px",
    },
  },
  midBlue: {
    title: "Blue",
    show: true,
    colors: {
      primary: "#f1faee", // non heading text
      secondary: "#f1faee", // heading text
      tertiary: "#2c9ad1", // background
      quaternary: "blue", // ?
      quinary: "red", // ?
    },
    fontSizes: {
      h1: "40px",
      h2: "30px",
      header: "64px",
      paragraph: "28px",
      text: "28px",
    },
  },
  dblue: {
    title: "Dark Blue",
    show: true,
    colors: {
      primary: "#f1faee", // non heading text
      secondary: "#f1faee", // heading text
      tertiary: "#1d3557", // background
      quaternary: "blue", // ?
      quinary: "red", // ?
    },
    fontSizes: {
      h1: "40px",
      h2: "30px",
      header: "64px",
      paragraph: "28px",
      text: "28px",
    },
  },
  red: {
    title: "Red",
    show: true,
    colors: {
      primary: "#fff", // non heading text
      secondary: "#fff", // heading text
      tertiary: "#d90429", // background
      quaternary: "blue", // ?
      quinary: "red", // ?
    },
    fontSizes: {
      h1: "40px",
      h2: "30px",
      header: "64px",
      paragraph: "28px",
      text: "28px",
    },
  },
  purple: {
    title: "Purple",
    show: true,
    colors: {
      primary: "#fff", // non heading text
      secondary: "#fff", // heading text
      tertiary: "#320a80", // background
      quaternary: "blue", // ?
      quinary: "red", // ?
    },
    fontSizes: {
      h1: "40px",
      h2: "30px",
      header: "64px",
      paragraph: "28px",
      text: "28px",
    },
  },
  green: {
    title: "Green",
    show: true,
    colors: {
      primary: "#fff", // non heading text
      secondary: "#fff", // heading text
      tertiary: "#006466", // background
      quaternary: "blue", // ?
      quinary: "red", // ?
    },
    fontSizes: {
      h1: "40px",
      h2: "30px",
      header: "64px",
      paragraph: "28px",
      text: "28px",
    },
  },
  custom: {
    title: "Custom",
    show: true,
    colors: {
      primary: "#444", // non heading text
      secondary: "#444", // heading text
      tertiary: "#FFF", // background
    },
    fontSizes: {
      h1: "40px",
      h2: "30px",
      header: "64px",
      paragraph: "28px",
      text: "28px",
    },
  },
};
export const defaultTheme = "purple";

const ShareModal = ({
  modalState,
  setModalState,
  title = "New Presentation",
  existing,
  refreshList,
  onSuccess,
}: {
  modalState: boolean;
  setModalState: (state: boolean) => void;
  title?: string;
  existing?: PresentationInterface;
  refreshList?: () => void;
  onSuccess?: () => void;
}): React.ReactElement => {
  const { experiments: allExperiments } = useExperiments();
  //const [expStatus, setExpStatus] = useState("stopped");
  const [step, setStep] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [selectedSavedThemeId, setSelectedSavedThemeId] = useState<
    string | null
  >(null);
  const [saveThemeName, setSaveThemeName] = useState("");
  const [logoUploading, setLogoUploading] = useState(false);
  const { getOwnerDisplay, hasCommercialFeature } = useUser();
  const { blockFileUploads } = useOrgSettings();
  const hasPresentationStyling = hasCommercialFeature("adv-presentations");
  const canUploadLogo = hasUploadSupport() && !blockFileUploads;
  const { data: themesData, mutate: mutateThemes } = useApi<{
    status: number;
    themes: PresentationThemeInterface[];
  }>("/presentation-themes");
  const savedThemes = themesData?.themes ?? [];

  const form = useForm<Partial<PresentationInterface>>({
    defaultValues: {
      title: existing?.title || "A/B Test Review",
      description: existing?.description || date(new Date()),
      theme: existing?.theme || defaultTheme,
      customTheme: {
        ...(existing?.customTheme || {
          backgroundColor: "#3400a3",
          textColor: "#ffffff",
          headingFont: '"Helvetica Neue", Helvetica, Arial, sans-serif',
          bodyFont: '"Helvetica Neue", Helvetica, Arial, sans-serif',
        }),
        transition: (existing?.customTheme?.transition ??
          (existing as { transition?: string })?.transition ??
          "fade") as PresentationTransition,
        celebration: (existing?.customTheme?.celebration ??
          (existing as { celebration?: string })?.celebration ??
          "none") as PresentationCelebration,
        logoUrl:
          existing?.customTheme?.logoUrl ??
          (existing as { logoUrl?: string })?.logoUrl,
      },
      slides: existing?.slides || [],
      sharable: existing?.sharable ?? true,
    },
  });

  useEffect(() => {
    if (existing?.slides) {
      const newVal = {
        ...form.getValues(),
        title: existing?.title || "A/B Test Review",
        description: existing?.description || date(new Date()),
        theme: existing?.theme || defaultTheme,
        customTheme: {
          ...(existing?.customTheme || {
            backgroundColor: "#3400a3",
            textColor: "#ffffff",
            headingFont: '"Helvetica Neue", Helvetica, Arial, sans-serif',
            bodyFont: '"Helvetica Neue", Helvetica, Arial, sans-serif',
          }),
          transition: (existing?.customTheme?.transition ??
            (existing as { transition?: string })?.transition ??
            "fade") as PresentationTransition,
          celebration: (existing?.customTheme?.celebration ??
            (existing as { celebration?: string })?.celebration ??
            "none") as PresentationCelebration,
          logoUrl:
            existing?.customTheme?.logoUrl ??
            (existing as { logoUrl?: string })?.logoUrl,
        },
        slides: existing?.slides || [],
        sharable: existing?.sharable ?? true,
      };
      form.reset(newVal);

      // Try to match presentation's customTheme to a saved theme (for edit mode)
      const ct = newVal.customTheme;
      let matched: PresentationThemeInterface | undefined;
      if (existing?.theme === "custom" && ct && savedThemes.length > 0) {
        matched = savedThemes.find((t) => {
          const st = t.customTheme;
          return (
            (st?.backgroundColor ?? "") === (ct?.backgroundColor ?? "") &&
            (st?.textColor ?? "") === (ct?.textColor ?? "") &&
            (st?.headingFont ?? "") === (ct?.headingFont ?? "") &&
            (st?.bodyFont ?? "") === (ct?.bodyFont ?? "") &&
            (st?.logoUrl ?? "") === (ct?.logoUrl ?? "") &&
            (st?.transition ?? "fade") === (ct?.transition ?? "fade") &&
            (st?.celebration ?? "none") === (ct?.celebration ?? "none")
          );
        });
      }
      setSelectedSavedThemeId(matched?.id ?? null);
      setSaveThemeName(matched?.name ?? "");
    }
  }, [existing?.slides, existing?.theme, existing?.customTheme, savedThemes]);

  // When opening for edit, always start on the first step (Select Experiments)
  useEffect(() => {
    if (modalState && existing) {
      setStep(0);
    }
  }, [modalState, existing]);

  // Reset theme away from "custom" if user doesn't have adv-presentations
  useEffect(() => {
    if (!hasPresentationStyling && form.getValues("theme") === "custom") {
      form.setValue("theme", defaultTheme);
    }
  }, [hasPresentationStyling, existing?.theme]);

  const fontOptions = [
    {
      value: '"Helvetica Neue", Helvetica, Arial, sans-serif',
      label: "Helvetica Neue",
    },
    { value: "Arial", label: "Arial" },
    { value: "Impact", label: "Impact" },
    { value: '"Times New Roman", serif', label: "Times New Roman" },
    { value: "American Typewriter", label: "American Typewriter" },
    { value: "Courier, Monospace", label: "Courier" },
    { value: '"Comic Sans MS", "Comic Sans"', label: "Comic Sans" },
    { value: "Cursive", label: "Cursive" },
  ];

  const {
    items: experiments,
    searchInputProps,
    isFiltered,
  } = useSearch({
    items: allExperiments || [],
    defaultSortField: "id",
    localStorageKey: "experiments-share",
    searchFields: [
      "name",
      "hypothesis",
      "description",
      "tags",
      "trackingKey",
      "status",
      "id",
      "owner",
      "goalMetrics",
      "secondaryMetrics",
      "results",
      "analysis",
    ],
  });

  const { apiCall } = useAuth();

  const submitForm = async () => {
    const value = form.getValues();
    const l = { ...value };
    if (!hasPresentationStyling) {
      if (l.theme === "custom") {
        l.theme = defaultTheme;
        delete l.customTheme;
      } else if (l.customTheme) {
        const {
          logoUrl: _logoUrl,
          transition: _transition,
          celebration: _celebration,
          ...rest
        } = l.customTheme;
        l.customTheme = Object.keys(rest).length > 0 ? rest : undefined;
      }
    }
    // Optionally save/update theme when custom and name is set
    if (
      hasPresentationStyling &&
      value.theme === "custom" &&
      saveThemeName.trim()
    ) {
      const themeBody = {
        name: saveThemeName.trim(),
        customTheme: value.customTheme,
      };
      if (selectedSavedThemeId) {
        await apiCall<{ status: number }>(
          `/presentation-theme/${selectedSavedThemeId}`,
          { method: "PUT", body: JSON.stringify(themeBody) },
        );
      } else {
        await apiCall<{ status: number; theme: PresentationThemeInterface }>(
          "/presentation-theme",
          { method: "POST", body: JSON.stringify(themeBody) },
        );
      }
      mutateThemes();
    }

    await apiCall<{ status: number; message?: string }>(
      existing?.id ? `/presentation/${existing.id}` : "/presentation",
      { method: "POST", body: JSON.stringify(l) },
    );

    track(existing?.id ? "Presentation edited" : "Presentation created");
    onSuccess?.();
    refreshList?.();
  };

  const byId = new Map();
  const byStatus: {
    stopped: ExperimentInterfaceStringDates[];
    archived: ExperimentInterfaceStringDates[];
    //draft: ExperimentInterfaceStringDates[];
    running: ExperimentInterfaceStringDates[];
    //myDrafts: ExperimentInterfaceStringDates[];
  } = {
    stopped: [],
    archived: [],
    //draft: [],
    running: [],
    //myDrafts: [],
  };
  //const defaultGraph = "pill";

  // organize existing experiments by status
  experiments.forEach((test) => {
    if (test.archived) {
      byStatus.archived.push(test);
    } else if (test.status in byStatus) {
      byStatus[test.status].push(test);
    }
    byId.set(test.id, test);
  });

  const selectedExperiments = new Map();
  const value = {
    slides: form.watch("slides"),
    theme: form.watch("theme"),
    customTheme: form.watch("customTheme"),
    title: form.watch("title"),
    description: form.watch("description"),
  };
  value?.slides?.forEach((obj: PresentationSlide) => {
    selectedExperiments.set(obj.id, byId.get(obj.id));
  });

  // Ensure logo URL is loadable (API may return relative paths like /upload/xxx)
  const loadableLogoUrl = value.customTheme?.logoUrl?.startsWith("/")
    ? getApiHost() + value.customTheme.logoUrl
    : value.customTheme?.logoUrl;

  const setSelectedExperiments = (exp: ExperimentInterfaceStringDates) => {
    if (selectedExperiments.has(exp.id)) {
      selectedExperiments.delete(exp.id);
    } else {
      selectedExperiments.set(exp.id, exp);
    }
    const exps: PresentationSlide[] = [];
    // once we add options, we'll have to make this merge in previous options per exp
    Array.from(selectedExperiments.keys()).forEach((e) => {
      exps.push({ id: e, type: "experiment" });
    });
    form.setValue("slides", exps);
  };

  const presThemes: { value: string; label: string }[] = [];
  for (const [key, value] of Object.entries(presentationThemes)) {
    if (value.show && (hasPresentationStyling || key !== "custom")) {
      presThemes.push({
        value: key,
        label: value.title,
      });
    }
  }
  savedThemes.forEach((t) => {
    presThemes.push({ value: `saved:${t.id}`, label: t.name });
  });

  const handleThemeChange = (v: string) => {
    if (v.startsWith("saved:")) {
      const id = v.slice(6);
      const t = savedThemes.find((th) => th.id === id);
      if (t) {
        setSelectedSavedThemeId(t.id);
        setSaveThemeName(t.name);
        form.setValue("theme", "custom");
        form.setValue("customTheme", t.customTheme);
      }
    } else {
      setSelectedSavedThemeId(null);
      setSaveThemeName("");
      form.setValue("theme", v);
      // Non-custom themes don't support celebration or logo—reset to defaults
      form.setValue("customTheme", {
        ...form.getValues("customTheme"),
        celebration: "none",
        logoUrl: undefined,
        transition: "fade",
      });
    }
  };

  const currentThemeValue = (() => {
    const theme = form.watch("theme");
    if (theme === "custom" && selectedSavedThemeId) {
      return `saved:${selectedSavedThemeId}`;
    }
    return theme ?? defaultTheme;
  })();

  if (!modalState) return <></>;

  const statusTab =
    byStatus.stopped.length > 0
      ? "stopped"
      : byStatus.running.length > 0
        ? "running"
        : "archived";

  const flush = { marginBottom: 0 };

  const selectPage = (
    <Grid columns={{ initial: "1", md: "280px minmax(0, 1fr)" }} gap="6">
      <Flex direction="column" gap="3">
        <Heading as="h4" size="xs">
          Experiments to present
        </Heading>
        {(value.slides?.length ?? 0) > 0 ? (
          <SortableSlideList
            slides={value.slides ?? []}
            names={byId}
            setSlides={(slides) => form.setValue("slides", slides)}
          />
        ) : (
          <Text color="text-low">Choose experiments from the list</Text>
        )}
      </Flex>
      <Flex direction="column" gap="3" minWidth="0">
        <Field
          placeholder="Search..."
          type="search"
          containerStyle={flush}
          {...searchInputProps}
        />
        {!allExperiments?.length ? (
          <Callout status="info">
            You need some experiments to share first
          </Callout>
        ) : (
          <Tabs defaultValue={statusTab}>
            <TabsList>
              {Object.keys(byStatus).map((status) => (
                <TabsTrigger key={status} value={status}>
                  {capitalizeFirstLetter(status)}
                  <Badge
                    label={String(byStatus[status].length)}
                    size="xs"
                    color="gray"
                    variant="soft"
                    radius="full"
                    ml="1"
                  />
                </TabsTrigger>
              ))}
            </TabsList>
            {Object.keys(byStatus).map((status) => (
              <TabsContent key={status} value={status}>
                <Box pt="3">
                  <Table variant="list" roundedCorners scrollX>
                    <TableHeader>
                      <TableRow>
                        <TableColumnHeader style={{ width: 40 }} />
                        <TableColumnHeader>Experiment</TableColumnHeader>
                        <TableColumnHeader>Tags</TableColumnHeader>
                        <TableColumnHeader>Owner</TableColumnHeader>
                        <TableColumnHeader>Ended</TableColumnHeader>
                        <TableColumnHeader>Result</TableColumnHeader>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {byStatus[status].length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={6}>
                            <Text color="text-low">
                              No {isFiltered ? "matching " : ""}
                              {status} experiments
                            </Text>
                          </TableCell>
                        </TableRow>
                      ) : null}
                      {[...byStatus[status]]
                        .sort(
                          (a, b) =>
                            getValidDate(
                              b.phases[b.phases.length - 1]?.dateEnded,
                            ).getTime() -
                            getValidDate(
                              a.phases[a.phases.length - 1]?.dateEnded,
                            ).getTime(),
                        )
                        .map((e: ExperimentInterfaceStringDates) => {
                          const phase = e.phases[e.phases.length - 1];
                          if (!phase) return null;
                          const hasScreenShots = getLatestPhaseVariations(
                            e,
                          ).every((v) => v.screenshots.length > 0);
                          return (
                            <TableRow
                              key={e.id}
                              onClick={() => setSelectedExperiments(e)}
                              style={{ cursor: "pointer" }}
                            >
                              {/* The checkbox toggles itself; its form events
                                  must not reach the row's toggle too. */}
                              <TableCell
                                style={{ width: 40 }}
                                onClick={(ev) => ev.stopPropagation()}
                              >
                                <Flex>
                                  <Checkbox
                                    value={selectedExperiments.has(e.id)}
                                    setValue={() => setSelectedExperiments(e)}
                                  />
                                </Flex>
                              </TableCell>
                              <TableCell>
                                <Flex align="center" gap="2">
                                  <Text weight="medium">{e.name}</Text>
                                  {hasScreenShots ? null : (
                                    <Tooltip content="This experiment is missing screenshots">
                                      <Flex
                                        style={{ color: "var(--amber-11)" }}
                                      >
                                        <PiWarning />
                                      </Flex>
                                    </Tooltip>
                                  )}
                                </Flex>
                              </TableCell>
                              <TableCell>
                                <SortedTags
                                  tags={Object.values(e.tags)}
                                  useFlex
                                  maxVisibleTags={1}
                                />
                              </TableCell>
                              <TableCell style={{ whiteSpace: "nowrap" }}>
                                {getOwnerDisplay(e.owner)}
                              </TableCell>
                              <TableCell style={{ whiteSpace: "nowrap" }}>
                                <Tooltip
                                  content={datetime(phase.dateEnded ?? "")}
                                >
                                  <span>{ago(phase.dateEnded ?? "")}</span>
                                </Tooltip>
                              </TableCell>
                              <TableCell style={{ whiteSpace: "nowrap" }}>
                                {e.results ? (
                                  <ResultsIndicator results={e.results} />
                                ) : (
                                  <Text color="text-low">No results</Text>
                                )}
                              </TableCell>
                            </TableRow>
                          );
                        })}
                    </TableBody>
                  </Table>
                </Box>
              </TabsContent>
            ))}
          </Tabs>
        )}
      </Flex>
    </Grid>
  );

  const customStyling = value.theme === "custom" && hasPresentationStyling;

  const optionsPage = (
    <Grid
      columns={{ initial: "1", md: "minmax(0, 1fr) minmax(0, 1fr)" }}
      gap="6"
    >
      <Flex direction="column" gap="4">
        <Field
          label="Title"
          containerStyle={flush}
          {...form.register("title")}
        />
        <Field
          label="Subtitle"
          containerStyle={flush}
          {...form.register("description")}
        />
        <SelectField
          containerStyle={flush}
          label="Presentation theme"
          value={currentThemeValue}
          onChange={handleThemeChange}
          options={presThemes}
        />
        {!hasPresentationStyling && (
          <PremiumCallout
            commercialFeature="adv-presentations"
            dismissible={false}
            id="adv-presentations-new-pres"
          >
            <strong>Customize your presentations</strong>: Add logos, theme
            colors, and select advanced options.
          </PremiumCallout>
        )}
        {customStyling && (
          <>
            {(canUploadLogo || value.customTheme?.logoUrl) && (
              <Flex direction="column" gap="2">
                <Text
                  as="label"
                  weight="medium"
                  htmlFor="presentation-logo-upload"
                >
                  Company logo
                </Text>
                {value.customTheme?.logoUrl ? (
                  <Flex align="center" gap="3">
                    <Box
                      p="2"
                      style={{
                        backgroundColor: value.customTheme?.backgroundColor,
                        borderRadius: "var(--radius-2)",
                      }}
                    >
                      <AuthorizedImage
                        src={loadableLogoUrl}
                        alt="Logo"
                        style={{
                          maxHeight: 48,
                          maxWidth: 120,
                          objectFit: "contain",
                        }}
                      />
                    </Box>
                    <Button
                      color="red"
                      variant="ghost"
                      onClick={() =>
                        form.setValue("customTheme.logoUrl", undefined)
                      }
                    >
                      Remove
                    </Button>
                  </Flex>
                ) : (
                  <Box>
                    <input
                      type="file"
                      accept="image/*"
                      hidden
                      id="presentation-logo-upload"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        setLogoUploading(true);
                        try {
                          const { fileURL } = await uploadFile(apiCall, file);
                          form.setValue("customTheme.logoUrl", fileURL);
                        } catch (err) {
                          setSaveError(err?.message ?? "Upload failed");
                        } finally {
                          setLogoUploading(false);
                          e.target.value = "";
                        }
                      }}
                    />
                    <Button
                      variant="outline"
                      size="sm"
                      loading={logoUploading}
                      onClick={() =>
                        document
                          .getElementById("presentation-logo-upload")
                          ?.click()
                      }
                    >
                      Upload logo
                    </Button>
                  </Box>
                )}
                <Text size="sm" color="text-low">
                  Shown on the title slide
                </Text>
              </Flex>
            )}
            <SelectField
              containerStyle={flush}
              label="Celebration"
              helpText="Plays on winning experiments"
              value={form.watch("customTheme.celebration") ?? "none"}
              onChange={(v) =>
                form.setValue(
                  "customTheme.celebration",
                  v as PresentationCelebration,
                )
              }
              options={[
                { value: "none", label: "None" },
                { value: "confetti", label: "Confetti" },
                { value: "emoji", label: "Emoji confetti" },
                { value: "stars", label: "Stars" },
                { value: "random", label: "Random" },
                { value: "cash", label: "Cash" },
              ]}
            />
            <SelectField
              containerStyle={flush}
              label="Slide transition"
              value={form.watch("customTheme.transition") ?? "fade"}
              onChange={(v) =>
                form.setValue(
                  "customTheme.transition",
                  v as PresentationTransition,
                )
              }
              options={[
                { value: "none", label: "None" },
                { value: "fade", label: "Fade" },
                { value: "slide", label: "Slide" },
              ]}
            />
            <SelectField
              containerStyle={flush}
              label="Heading font"
              value={form.watch("customTheme.headingFont") ?? ""}
              onChange={(v) => form.setValue("customTheme.headingFont", v)}
              options={fontOptions}
            />
            <SelectField
              containerStyle={flush}
              label="Body font"
              value={form.watch("customTheme.bodyFont") ?? ""}
              onChange={(v) => form.setValue("customTheme.bodyFont", v)}
              options={fontOptions}
            />
            <Grid columns="1fr 1fr" gap="4">
              <Flex direction="column" gap="2">
                <Text as="label" weight="medium">
                  Background color
                </Text>
                <HexColorPicker
                  onChange={(c) =>
                    form.setValue("customTheme.backgroundColor", c)
                  }
                  color={value.customTheme?.backgroundColor || ""}
                  style={{ width: "100%" }}
                />
              </Flex>
              <Flex direction="column" gap="2">
                <Text as="label" weight="medium">
                  Text color
                </Text>
                <HexColorPicker
                  onChange={(c) => form.setValue("customTheme.textColor", c)}
                  color={value.customTheme?.textColor || ""}
                  style={{ width: "100%" }}
                />
              </Flex>
            </Grid>
            <Field
              containerStyle={flush}
              label="Theme name"
              value={saveThemeName}
              onChange={(e) => setSaveThemeName(e.target.value)}
              placeholder="Optional"
              helpText="Name it to save this theme for your team; leave blank to use it here only"
            />
          </>
        )}
      </Flex>
      <Flex
        direction="column"
        gap="2"
        minWidth="0"
        style={{ position: "sticky", top: 0, alignSelf: "start" }}
      >
        <Flex align="baseline" gap="2" wrap="wrap">
          <Heading as="h4" size="xs">
            Preview
          </Heading>
          <Text size="sm" color="text-low">
            Use the arrow keys to change slides
          </Text>
        </Flex>
        {(value.slides?.length ?? 0) > 0 ? (
          <Box
            style={{
              width: "100%",
              height: 350,
              overflow: "hidden",
              position: "relative",
              borderRadius: "var(--radius-3)",
            }}
          >
            <Preview
              expIds={value.slides?.map((o) => o.id).join(",") ?? ""}
              title={value.title ?? ""}
              desc={value.description ?? ""}
              theme={value.theme ?? ""}
              backgroundColor={
                value.customTheme?.backgroundColor?.replace("#", "") ?? ""
              }
              textColor={value.customTheme?.textColor?.replace("#", "") ?? ""}
              headingFont={value.customTheme?.headingFont}
              bodyFont={value.customTheme?.bodyFont}
              customTheme={{
                logoUrl: loadableLogoUrl,
                celebration: value.customTheme?.celebration ?? "none",
                transition: value.customTheme?.transition ?? "fade",
              }}
            />
          </Box>
        ) : (
          <Flex
            align="center"
            justify="center"
            style={{
              height: 350,
              border: "1px dashed var(--gray-a6)",
              borderRadius: "var(--radius-3)",
            }}
          >
            <Text color="text-low">Select experiments on the first step</Text>
          </Flex>
        )}
      </Flex>
    </Grid>
  );

  return (
    <ModalPaged
      open={true}
      trackingEventModalType=""
      close={() => setModalState(false)}
      header={title}
      size="max"
      page={step === 0 ? "select" : "options"}
      setPage={(id) => setStep(id === "select" ? 0 : 1)}
      cta="Save"
      submit={async () => {
        await submitForm();
      }}
      pages={[
        {
          id: "select",
          label: "Select experiments",
          content: selectPage,
        },
        {
          id: "options",
          label: "Presentation options",
          content: (
            <>
              {optionsPage}
              {saveError ? (
                <Box mt="4">
                  <HelperText status="error">{saveError}</HelperText>
                </Box>
              ) : null}
            </>
          ),
        },
      ]}
    />
  );
};

export default ShareModal;
