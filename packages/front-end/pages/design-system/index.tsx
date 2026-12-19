import React, { useEffect, useMemo } from "react";
import { Flex } from "@radix-ui/themes";
import Text from "@/ui/Text";
import Link from "@/ui/Link";
import Frame from "@/ui/Frame";

import AnalysisResultSummaryStories from "@/ui/AnalysisResultSummary.stories";
import SizeCohesionStories from "@/ui/SizeCohesion.stories";
import AvatarStories from "@/ui/Avatar.stories";
import BadgeStories from "@/ui/Badge.stories";
import BottomSheetStories from "@/ui/BottomSheet.stories";
import BreadcrumbsStories from "@/ui/Breadcrumbs.stories";
import ButtonStories from "@/ui/Button.stories";
import CalloutStories from "@/ui/Callout.stories";
import ColumnResizeHandleStories from "@/ui/ColumnResizeHandle.stories";
import ColumnSettingsStories from "@/ui/ColumnSettings.stories";
import ColumnSettingsButtonStories from "@/ui/ColumnSettingsButton.stories";
import CheckboxStories from "@/ui/Checkbox.stories";
import CollapseStories from "@/ui/Collapse.stories";
import DataListStories from "@/ui/DataList.stories";
import DatePickerStories from "@/ui/DatePicker.stories";
import DropdownMenuStories from "@/ui/DropdownMenu.stories";
import ExperimentResultIndicatorStories from "@/ui/ExperimentResultIndicator.stories";
import FieldStories from "@/ui/Field.stories";
import ExperimentStatusIndicatorStories from "@/ui/ExperimentStatusIndicator.stories";
import TextStories from "@/ui/Text.stories";
import TruncatedTextStories from "@/ui/TruncatedText.stories";
import TextFieldStories from "@/ui/TextField.stories";
import HeadingStories from "@/ui/Heading.stories";
import HelperTextStories from "@/ui/HelperText.stories";
import HoverCardStories from "@/ui/HoverCard.stories";
import LabelWithHelpStories from "@/ui/LabelWithHelp.stories";
import LinkStories from "@/ui/Link.stories";
import MentionChipStories from "@/ui/MentionChip.stories";
import MetadataStories from "@/ui/Metadata.stories";
import PaginationStories from "@/ui/Pagination.stories";
import PopoverStories from "@/ui/Popover.stories";
import PremiumCalloutStories from "@/ui/PremiumCallout.stories";
import RadioCardsStories from "@/ui/RadioCards.stories";
import RadioGroupStories from "@/ui/RadioGroup.stories";
import ScrollAreaStories from "@/ui/ScrollArea.stories";
import MultiSelectFieldStories from "@/ui/MultiSelectField.stories";
import StringArrayFieldStories from "@/ui/StringArrayField.stories";
import SegmentedControlStories from "@/ui/SegmentedControl.stories";
import SelectStories from "@/ui/Select.stories";
import SelectFieldStories from "@/ui/SelectField.stories";
import SliderStories from "@/ui/Slider.stories";
import StepperStories from "@/ui/Stepper.stories";
import SwitchStories from "@/ui/Switch.stories";
import TableStories from "@/ui/Table.stories";
import TabsStories from "@/ui/Tabs.stories";
import TooltipStories from "@/ui/Tooltip.stories";
import ProgressBarStories from "@/ui/ProgressBar.stories";
import RichTextEditorStories from "@/ui/RichTextEditor.stories";
import VariationLabelStories from "@/ui/VariationLabel.stories";
import VariationNumberStories from "@/ui/VariationNumber.stories";
import VariationStatsTableStories from "@/ui/VariationStatsTable.stories";
import DrawerStories from "@/ui/Drawer/Drawer.stories";
import ModalStories from "@/ui/Modal/Modal.stories";

type StoryEntry = {
  name: string;
  description?: React.ReactNode;
  Stories: () => React.ReactNode;
};

const PAGE_BOTTOM_PADDING = 16;
// Under the header (--header-height) and the page's top padding
// (--page-top-padding, which the page uses too), both from global.scss.
const SIDEBAR_TOP_OFFSET =
  "calc(var(--header-height) + var(--page-top-padding))";
const SIDEBAR_MAX_HEIGHT = `calc(100vh - var(--header-height) - var(--page-top-padding) - ${PAGE_BOTTOM_PADDING}px)`;

export default function DesignSystemPage() {
  // The browser looks for a linked story before the app has drawn the page.
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id) document.getElementById(id)?.scrollIntoView();
  }, []);

  const components = [
    {
      name: "AnalysisResultSummary",
      description: (
        <>
          This displays the results of an analysis in a compact way. It is
          usually rendered inside of a Tooltip or Popover when hovering over
          Experiment results.
        </>
      ),
      Stories: AnalysisResultSummaryStories,
    },
    { name: "Avatar", Stories: AvatarStories },
    { name: "Badge", Stories: BadgeStories },
    { name: "BottomSheet", Stories: BottomSheetStories },
    { name: "Breadcrumbs", Stories: BreadcrumbsStories },
    { name: "Button", Stories: ButtonStories },
    { name: "Callout", Stories: CalloutStories },
    { name: "ColumnResizeHandle", Stories: ColumnResizeHandleStories },
    { name: "ColumnSettings", Stories: ColumnSettingsStories },
    {
      name: "ColumnSettingsButton",
      Stories: ColumnSettingsButtonStories,
    },
    { name: "Checkbox", Stories: CheckboxStories },
    { name: "Collapse", Stories: CollapseStories },
    { name: "DataList", Stories: DataListStories },
    { name: "DatePicker", Stories: DatePickerStories },
    { name: "DropdownMenu", Stories: DropdownMenuStories },
    {
      name: "ExperimentResultIndicator",
      Stories: ExperimentResultIndicatorStories,
    },
    {
      name: "ExperimentStatusIndicator",
      Stories: ExperimentStatusIndicatorStories,
    },
    { name: "VariationLabel", Stories: VariationLabelStories },
    { name: "VariationNumber", Stories: VariationNumberStories },
    { name: "VariationStatsTable", Stories: VariationStatsTableStories },
    { name: "Text", Stories: TextStories },
    { name: "TruncatedText", Stories: TruncatedTextStories },
    {
      name: "TextField",
      description:
        "Radix-based single-line text input with design system sizing, labels, and validation states. Supports native input types (text, number, password, email, etc.) and standard HTML validation attributes (required, min, max, pattern, minLength, maxLength, step, …).",
      Stories: TextFieldStories,
    },
    { name: "Heading", Stories: HeadingStories },
    { name: "HelperText", Stories: HelperTextStories },
    {
      name: "LabelWithHelp",
      description:
        "A field/checkbox label with an optional PiInfo help tooltip and an optional trailing adornment (e.g. a PremiumTooltip). The help icon and adornment guard their own clicks so interacting with them never toggles the control the label is attached to.",
      Stories: LabelWithHelpStories,
    },
    { name: "HoverCard", Stories: HoverCardStories },
    { name: "Link", Stories: LinkStories },
    { name: "MentionChip", Stories: MentionChipStories },
    { name: "Metadata", Stories: MetadataStories },
    { name: "Pagination", Stories: PaginationStories },
    { name: "Popover", Stories: PopoverStories },
    { name: "PremiumCallout", Stories: PremiumCalloutStories },
    { name: "ProgressBar", Stories: ProgressBarStories },
    { name: "RadioCards", Stories: RadioCardsStories },
    { name: "RadioGroup", Stories: RadioGroupStories },
    { name: "ScrollArea", Stories: ScrollAreaStories },
    { name: "SegmentedControl", Stories: SegmentedControlStories },
    { name: "Select", Stories: SelectStories },
    {
      name: "Field (legacy text input)",
      description:
        "Bootstrap-based text input. Prefer TextField for new work; this component remains for legacy forms and textareas.",
      Stories: FieldStories,
    },
    { name: "SelectField (legacy)", Stories: SelectFieldStories },
    { name: "MultiSelectField", Stories: MultiSelectFieldStories },
    { name: "StringArrayField", Stories: StringArrayFieldStories },
    { name: "Slider", Stories: SliderStories },
    { name: "Stepper", Stories: StepperStories },
    { name: "Switch", Stories: SwitchStories },
    { name: "Table", Stories: TableStories },
    { name: "Tabs", Stories: TabsStories },
    { name: "Tooltip", Stories: TooltipStories },
    { name: "Modal", Stories: ModalStories },
    { name: "Drawer", Stories: DrawerStories },
    { name: "RichTextEditor", Stories: RichTextEditorStories },
  ] satisfies StoryEntry[];

  const entries = useMemo(
    () =>
      components
        .map((c) => ({
          ...c,
          id: `${slugify(c.name)}-story`,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [components],
  );

  return (
    // Not in the page frame (a pre-sign-in page), so it takes the frame's
    // top padding itself, for its sidebar to stick where it sits.
    <div className="pb-3" style={{ paddingTop: "var(--page-top-padding)" }}>
      <Flex gap="6">
        <nav
          aria-label="Components"
          style={{
            position: "sticky",
            top: SIDEBAR_TOP_OFFSET,
            alignSelf: "flex-start",
            minWidth: 220,
            maxHeight: SIDEBAR_MAX_HEIGHT,
            overflow: "hidden",
            display: "flex",
            flexDirection: "column",
          }}
        >
          <Text as="div" weight="semibold" mb="2">
            Components
          </Text>
          <ul
            style={{
              listStyle: "none",
              padding: 0,
              margin: 0,
              overflowY: "auto",
              minHeight: 0,
              paddingRight: 8,
            }}
          >
            <li style={{ marginBottom: 8 }}>
              <Link href="#size-cohesion">Size cohesion</Link>
            </li>
            {entries.map(({ name, id }) => (
              <li key={id} style={{ marginBottom: 8 }}>
                <Link href={`#${id}`}>{name}</Link>
              </li>
            ))}
          </ul>
        </nav>

        <div className="container-fluid" style={{ flex: 1 }}>
          <h1 className="mb-4">GrowthBook Design System</h1>
          <div className="pagecontents">
            <Flex gap="4" direction="column">
              <Frame
                id="size-cohesion"
                style={{ scrollMarginTop: "calc(var(--header-height) + 34px)" }}
              >
                <Flex direction="column" gap="3">
                  <h3 className="mb-1">Size cohesion</h3>
                  <Text>
                    Every @/ui component takes a t-shirt size. sm / md / lg / xl
                    map to Radix 1 / 2 / 3 / 4 through one shared map in
                    ui/sizes.ts, and xs and 2xl are names with no shared
                    meaning. A component supports a subset of the ladder and
                    never renames it, so the gaps listed under each step are
                    real. The break-outs at the end keep their own map; Heading
                    and Modal are the two that matter.
                  </Text>
                  <SizeCohesionStories />
                </Flex>
              </Frame>
              {entries.map(({ name, description, Stories, id }) => (
                <Frame
                  key={id}
                  id={id}
                  style={{
                    scrollMarginTop: "calc(var(--header-height) + 34px)",
                  }}
                >
                  <Flex direction="column" gap="3">
                    <h3 className="mb-1">{name}</h3>
                    <Text>{description}</Text>
                    <Stories />
                  </Flex>
                </Frame>
              ))}
            </Flex>
          </div>
        </div>
      </Flex>
    </div>
  );
}

DesignSystemPage.preAuth = true;
DesignSystemPage.preAuthTopNav = true;

function slugify(s: string) {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
}
