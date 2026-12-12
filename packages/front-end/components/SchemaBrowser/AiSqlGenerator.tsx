import { useRef, useState, type ReactNode } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { useGrowthBook } from "@growthbook/growthbook-react";
import { BsStars } from "react-icons/bs";
import { formatAIRateLimitRetryMessage } from "shared/ai";
import Field from "@/components/Forms/Field";
import OptInModal from "@/components/License/OptInModal";
import Tooltip from "@/components/Tooltip/Tooltip";
import { useAISettings } from "@/hooks/useOrgSettings";
import { useAuth } from "@/services/auth";
import track from "@/services/track";
import { useUser } from "@/services/UserContext";
import Button from "@/ui/Button";
import useMediaQuery from "@/hooks/useMediaQuery";
import { PHONE_QUERY } from "@/components/Layout/constants";
import HelperText from "@/ui/HelperText";
import { Popover } from "@/ui/Popover";

type AiSqlGeneratorControls = {
  trigger: ReactNode;
};

export default function AiSqlGenerator({
  children,
  datasourceId,
  disabled = false,
  onAgreementModalOpenChange,
  onLoadingChange,
  onSqlGenerated,
}: {
  children: (controls: AiSqlGeneratorControls) => ReactNode;
  datasourceId: string;
  disabled?: boolean;
  onAgreementModalOpenChange?: (open: boolean) => void;
  onLoadingChange?: (loading: boolean) => void;
  onSqlGenerated: (sql: string) => void;
}) {
  const { apiCall } = useAuth();
  const { hasCommercialFeature } = useUser();
  const { aiEnabled, aiAgreedTo } = useAISettings();
  const gb = useGrowthBook();
  const [isOpen, setIsOpen] = useState(false);
  const isPhone = useMediaQuery(PHONE_QUERY);
  const [input, setInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [agreementModalOpen, setAgreementModalOpen] = useState(false);

  const updateLoading = (value: boolean) => {
    setLoading(value);
    onLoadingChange?.(value);
  };

  const openAgreementModal = () => {
    setAgreementModalOpen(true);
    setTimeout(() => {
      onAgreementModalOpenChange?.(true);
    }, 0);
  };

  const generateSql = async () => {
    if (disabled) return;
    if (!aiAgreedTo) {
      openAgreementModal();
      return;
    }
    if (!aiEnabled) {
      setError("AI is disabled for your organization. Adjust in settings.");
      return;
    }

    const temperature =
      gb?.getFeatureValue("ai-suggestions-temperature", 0.1) || 0.1;
    track("ai-suggestion", { source: "sql-explorer", type: "suggest" });
    setError(null);
    updateLoading(true);
    apiCall(
      "/saved-queries/generateSQL",
      {
        method: "POST",
        body: JSON.stringify({
          input,
          datasourceId,
          temperature,
        }),
      },
      (responseData) => {
        if (responseData.status === 429) {
          setError(formatAIRateLimitRetryMessage(responseData.retryAfter));
        } else if (responseData.message) {
          setError("Error getting AI suggestion: " + responseData.message);
          throw new Error(responseData.message);
        } else {
          setError("Error getting AI suggestion");
        }
        updateLoading(false);
      },
    )
      .then((res: { data: { sql: string; errors: string[] } }) => {
        onSqlGenerated(res.data.sql);
        if (res.data.errors?.length) {
          setError(res.data.errors.join(", "));
        } else {
          setIsOpen(false);
        }
      })
      .catch(() => {
        // Error handling is done by the apiCall errorHandler
      })
      .finally(() => {
        updateLoading(false);
      });
  };

  const handleTriggerClick = () => {
    if (!hasCommercialFeature("ai-suggestions")) {
      throw new Error(
        "AI suggestions are not enabled for your organization. Please contact your administrator.",
      );
    }
    if (!aiEnabled) {
      throw new Error(
        "AI suggestions are disabled for your organization. Please contact your administrator.",
      );
    }

    if (!aiAgreedTo) {
      openAgreementModal();
    }

    setIsOpen(!isOpen);
  };

  const anchorRef = useRef<HTMLDivElement>(null);
  const button = (
    <Button
      size="sm"
      variant="outline"
      disabled={disabled}
      onClick={handleTriggerClick}
      icon={<BsStars />}
      aria-expanded={isOpen}
      style={{ whiteSpace: "nowrap" }}
    >
      {isPhone ? "Generate…" : "Generate Query…"}
    </Button>
  );

  // A popover, so the prompt leaves the editor and its panes their height.
  const trigger = (
    <Popover
      open={isOpen}
      onOpenChange={setIsOpen}
      anchorOnly
      // The button toggles the prompt itself, so a press on it isn't "outside".
      onInteractOutside={(e) => {
        if (e.target instanceof Node && anchorRef.current?.contains(e.target)) {
          e.preventDefault();
        }
      }}
      trigger={
        <Box display="inline-block" ref={anchorRef}>
          <Tooltip
            body={
              aiEnabled ? (
                ""
              ) : (
                <>
                  Org admins can enable AI powered SQL generation in{" "}
                  <strong>General Settings</strong>.
                </>
              )
            }
          >
            {button}
          </Tooltip>
        </Box>
      }
      side="bottom"
      align="end"
      contentStyle={{ width: isPhone ? "calc(100vw - 32px)" : 420 }}
      collisionPadding={16}
      content={
        <Flex direction="column" gap="3">
          <Field
            label="Describe the data you want"
            textarea
            autoFocus
            value={input}
            placeholder="e.g. Top 10 users by revenue last month"
            disabled={disabled}
            onChange={(event) => setInput(event.target.value)}
            containerStyle={{ marginBottom: 0 }}
          />
          <HelperText status="info" size="sm">
            Generated queries may occasionally contain mistakes, especially with
            dates. Please double-check them before running.
          </HelperText>
          {error ? <HelperText status="error">{error}</HelperText> : null}
          <Flex justify="end">
            <Button
              onClick={generateSql}
              disabled={disabled || !input}
              loading={loading}
              icon={<BsStars />}
            >
              Generate SQL
            </Button>
          </Flex>
        </Flex>
      }
    />
  );

  return (
    <>
      {children({ trigger })}
      {agreementModalOpen && (
        <OptInModal
          agreement="ai"
          onClose={() => {
            onAgreementModalOpenChange?.(false);
            setAgreementModalOpen(false);
          }}
        />
      )}
    </>
  );
}
