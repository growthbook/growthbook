import { useRef, useState } from "react";
import { Box, Flex } from "@radix-ui/themes";
import { BsStars } from "react-icons/bs";
import { computeAIUsageData } from "shared/ai";
import SectionFrame from "@/components/SectionFrame";
import LoadingOverlay from "@/components/LoadingOverlay";
import Button from "@/ui/Button";
import HelperText from "@/ui/HelperText";
import { useAISettings } from "@/hooks/useOrgSettings";
import OptInModal from "@/components/License/OptInModal";
import { useUser } from "@/services/UserContext";
import PremiumTooltip from "@/components/Marketing/PremiumTooltip";
import track from "@/services/track";
import Markdown from "./Markdown";
import AIRichTextField from "./AIRichTextField";

type Props = {
  value: string;
  save: (text: string) => Promise<void>;
  canEdit?: boolean;
  canCreate?: boolean;
  label?: string;
  // Given one, it's a page section: the header holds its title and Edit.
  header?: string | JSX.Element;
  emptyHelperText?: string;
  aiSuggestFunction?: () => Promise<string>;
  aiButtonText?: string;
};

export default function MarkdownInlineEdit({
  value,
  save,
  canEdit = true,
  canCreate = true,
  label = "description",
  header = "",
  emptyHelperText,
  aiSuggestFunction,
  aiButtonText = "Get AI Suggestion",
}: Props) {
  const [edit, setEdit] = useState(false);
  const [val, setVal] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [aiAgreementModal, setAiAgreementModal] = useState(false);
  const aiSuggestionRef = useRef<string | undefined>(undefined);
  const { aiAgreedTo, aiEnabled } = useAISettings();
  const { hasCommercialFeature } = useUser();
  const hasAISuggestions = hasCommercialFeature("ai-suggestions");

  const startEdit = () => {
    setVal(value || "");
    setEdit(true);
  };
  const inSection = (content: JSX.Element) =>
    header ? (
      <SectionFrame
        title={header}
        actions={
          canEdit && !edit ? (
            <Button variant="ghost" onClick={startEdit}>
              Edit
            </Button>
          ) : null
        }
      >
        {content}
      </SectionFrame>
    ) : (
      content
    );

  if (edit) {
    return inSection(
      <Box position="relative">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (loading) return;
            setError(null);
            setLoading(true);
            try {
              await save(val);
              if (aiSuggestionRef.current) {
                track("markdown-inline-edit-saved-after-ai-suggestion", {
                  aiUsageData: computeAIUsageData({
                    value: val,
                    aiSuggestionText: aiSuggestionRef.current,
                  }),
                });
              }
              setEdit(false);
            } catch (e) {
              setError(e.message);
            }
            setLoading(false);
          }}
        >
          {loading && <LoadingOverlay />}
          <AIRichTextField
            value={val}
            onChange={setVal}
            autoFocus
            height="xs"
            collapsibleToolbar
            aiSuggestFunction={
              aiSuggestFunction ? () => aiSuggestFunction() : undefined
            }
            aiButtonText={aiButtonText}
            onAISuggestionReceived={(result) => {
              aiSuggestionRef.current = result;
            }}
          />
          {error ? (
            <HelperText status="error" mt="2">
              {error}
            </HelperText>
          ) : null}
          <Flex justify="end" gap="3" mt="3">
            <Button variant="ghost" onClick={() => setEdit(false)}>
              Cancel
            </Button>
            <Button type="submit">Save</Button>
          </Flex>
        </form>
      </Box>,
    );
  }

  return inSection(
    <Box position="relative">
      {loading && (
        <LoadingOverlay
          text={aiSuggestFunction ? "Generating..." : "Loading..."}
        />
      )}
      <Flex align="start" justify="between" gap="4">
        <Box className="" flexGrow="1">
          {value ? (
            <Markdown className="card-text">{value}</Markdown>
          ) : (
            <Box className="card-text">
              {canCreate ? (
                <>
                  <Box pt={header ? "0" : "3"}>
                    {emptyHelperText ? (
                      <em>{emptyHelperText}</em>
                    ) : (
                      <a
                        role="button"
                        className="link-purple"
                        onClick={(e) => {
                          e.preventDefault();
                          startEdit();
                        }}
                      >
                        <em>Add {label}</em>
                      </a>
                    )}
                  </Box>
                  {aiSuggestFunction && (
                    <Box pt={"5"} className="d-inline-block">
                      {!hasAISuggestions ? (
                        <PremiumTooltip commercialFeature="ai-suggestions">
                          <Button variant="soft" disabled={true}>
                            {aiButtonText}
                          </Button>
                        </PremiumTooltip>
                      ) : (
                        <Button
                          variant="soft"
                          onClick={async () => {
                            if (!aiAgreedTo) {
                              setAiAgreementModal(true);
                            } else if (!aiEnabled) {
                              setError(
                                "AI suggestions are not enabled for your organization. Enable it in settings.",
                              );
                              setEdit(true); // Error is only shown in edit mode
                            } else {
                              setError(null);
                              setLoading(true);
                              try {
                                const suggestion = await aiSuggestFunction();
                                track("ai-suggestion", {
                                  source: "markdown-inline-edit",
                                  type: "suggest",
                                });
                                if (suggestion) {
                                  aiSuggestionRef.current = suggestion;
                                  setVal(suggestion);
                                }
                                setLoading(false);
                                setEdit(true);
                              } catch (e) {
                                setLoading(false);
                                setError(e.message);
                                setEdit(true); // Error is only shown in edit mode
                              }
                            }
                          }}
                        >
                          {aiButtonText} <BsStars />
                        </Button>
                      )}
                    </Box>
                  )}
                </>
              ) : (
                <em>No {label}</em>
              )}
            </Box>
          )}
        </Box>
        {value && canEdit && !header && (
          <Box className="">
            <a
              role="button"
              className="link-purple"
              onClick={(e) => {
                e.preventDefault();
                startEdit();
              }}
            >
              <Button variant="ghost">Edit</Button>
            </a>
          </Box>
        )}
      </Flex>
      {aiAgreementModal && (
        <OptInModal agreement="ai" onClose={() => setAiAgreementModal(false)} />
      )}
    </Box>,
  );
}
