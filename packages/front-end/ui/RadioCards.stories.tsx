import { useState } from "react";
import { Flex, Text } from "@radix-ui/themes";
import SelectField from "@/components/Forms/SelectField";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import RadioCards from "./RadioCards";
import Avatar from "./Avatar";

export default function RadioCardsStories() {
  const [radioCardSelected, setRadioCardSelected] = useState("");
  const [ruleType, setRuleType] = useState("experiment");
  const [experimentSource, setExperimentSource] = useState("new");
  const [radioCardColumns, setRadioCardColumns] = useState<
    "1" | "2" | "3" | "4" | "5" | "6"
  >("1");

  return (
    <Flex direction="column" gap="2">
      <Text weight="medium">Configuration</Text>
      <SelectField
        size="legacy"
        label="Columns"
        value={radioCardColumns}
        options={[
          { label: "1", value: "1" },
          { label: "2", value: "2" },
          { label: "3", value: "3" },
          { label: "4", value: "4" },
          { label: "5", value: "5" },
          { label: "6", value: "6" },
        ]}
        sort={false}
        onChange={(v: "1" | "2" | "3" | "4" | "5" | "6") =>
          setRadioCardColumns(v)
        }
      />
      <Text weight="medium">Rendering (truncated descriptions, default)</Text>
      <RadioCards
        columns={radioCardColumns}
        width={radioCardColumns === "1" ? "400px" : undefined}
        value={radioCardSelected}
        setValue={(v) => {
          setRadioCardSelected(v);
        }}
        options={[
          {
            value: "k1",
            label: "Radio Card 1",
          },
          {
            value: "k2",
            label: "Radio Card 2 with avatar",
            avatar: <Avatar radius="small">BF</Avatar>,
          },
          {
            value: "k3",
            label: "Radio Card 3, with description",
            description: "This is a description",
            avatar: (
              <Avatar radius="small">
                <img src="https://app.growthbook.io/logo/growth-book-logomark-white.svg" />
              </Avatar>
            ),
          },
          {
            value: "k4",
            label: "Radio Card 4, disabled",
            description: "This is a description",
            disabled: true,
          },
          {
            value: "k5",
            label: "Radio Card 5, long title, long description",
            description:
              "This is a description. It is very long. It should wrap around without changing the width of the parent container.",
          },
          {
            value: "k6",
            label: (
              <PremiumTooltip
                // @ts-expect-error - fake feature that nobody has
                commercialFeature="unobtanium"
                body="This is an expensive popup message"
                usePortal={true}
              >
                Premium Card 6
              </PremiumTooltip>
            ),
            description: "You can't afford this",
          },
        ]}
      />
      <Text weight="medium">
        Rendering (wrapping descriptions, truncateDescription=false)
      </Text>
      <RadioCards
        columns={radioCardColumns}
        width={radioCardColumns === "1" ? "400px" : undefined}
        value={radioCardSelected}
        setValue={(v) => {
          setRadioCardSelected(v);
        }}
        truncateDescription={false}
        align="start"
        options={[
          {
            value: "w1",
            label: "Radio Card 1, short description",
            description: "This is a short description.",
          },
          {
            value: "w2",
            label: "Radio Card 2, long description",
            description:
              "This is a description. It is very long. It should wrap around without changing the width of the parent container.",
          },
          {
            value: "w3",
            label: "Radio Card 3, multi-paragraph description",
            description: (
              <>
                Descriptions can also be ReactNodes — useful when you need
                multiple paragraphs, links, or inline formatting that should
                wrap across several lines.
              </>
            ),
          },
        ]}
      />
      <Text weight="medium">
        Responsive columns (one on phones, three from sm up)
      </Text>
      <RadioCards
        columns={{ initial: "1", sm: "3" }}
        value={radioCardSelected}
        setValue={setRadioCardSelected}
        options={[
          { value: "r1", label: "Radio Card 1", description: "Stacks narrow" },
          { value: "r2", label: "Radio Card 2", description: "Stacks narrow" },
          { value: "r3", label: "Radio Card 3", description: "Stacks narrow" },
        ]}
      />
      <Text weight="medium">
        Follow-up choice in the selected card (selectedContent)
      </Text>
      <RadioCards
        width="400px"
        value={ruleType}
        setValue={setRuleType}
        options={[
          {
            value: "rollout",
            label: "Rollout",
            description: "Release to a percent of users.",
          },
          {
            value: "experiment",
            label: "Experiment",
            description: "Measure the impact of each variation.",
            selectedContent: (
              <RadioCards
                columns="2"
                width="100%"
                labelSize="md"
                labelWeight="medium"
                value={experimentSource}
                setValue={setExperimentSource}
                options={[
                  { value: "new", label: "Create new" },
                  { value: "existing", label: "Add existing" },
                ]}
              />
            ),
          },
        ]}
      />
    </Flex>
  );
}
