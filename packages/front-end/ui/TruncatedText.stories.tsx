import { Box, Flex } from "@radix-ui/themes";
import ValueDisplay from "@/components/Features/ValueDisplay";
import Button from "./Button";
import TruncatedText from "./TruncatedText";

const RETRY_POLICY = { attempts: 3, timeoutMs: 1500, backoff: "exponential" };

export default function TruncatedTextStories() {
  return (
    <Flex direction="column" gap="3">
      <Box width="200px">
        <TruncatedText text="Fits its container" />
      </Box>
      <Box width="200px">
        <TruncatedText text="A long value cut off to fit its container, in full on hover or focus" />
      </Box>
      <div>
        Inline, up to a width:{" "}
        <TruncatedText
          weight="semibold"
          maxWidth={160}
          text="a-very-long-feature-flag-key"
        />
      </div>
      <Box width="200px">
        <TruncatedText
          mono
          text="a_machine_facing_column_name_cut_off_to_fit"
        />
      </Box>
      <Box width="200px">
        <Button variant="ghost" truncate>
          <TruncatedText
            focusable={false}
            text="Inside a button, which stays the only tab stop"
          />
        </Button>
      </Box>
      <Box width="200px">
        <code>
          <TruncatedText
            maxLines={2}
            text="aLongConfigFieldKeyThatWrapsOntoASecondLineBeforeItIsCutOff"
          />
        </code>
      </Box>
      <Box width="200px">
        <code>
          <TruncatedText
            text={JSON.stringify(RETRY_POLICY)}
            popover={
              <Box style={{ minWidth: 300 }}>
                <ValueDisplay
                  value={JSON.stringify(RETRY_POLICY, null, 2)}
                  type="json"
                />
              </Box>
            }
          />
        </code>
      </Box>
    </Flex>
  );
}
