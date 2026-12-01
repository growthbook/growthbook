import { FC, useState } from "react";
import type { I18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useForm } from "react-hook-form";
import { ExperimentInterfaceStringDates } from "shared/types/experiment";
import { isURLTargeted } from "@growthbook/growthbook";
import { FaExclamationCircle } from "react-icons/fa";
import { getConnectionsSDKCapabilities } from "shared/sdk-versioning";
import clsx from "clsx";
import { FaTriangleExclamation } from "react-icons/fa6";
import { Box, Flex } from "@radix-ui/themes";
import { isCrossOriginRedirect, redirectKeepsStoredUrls } from "shared/util";
import useSDKConnections from "@/hooks/useSDKConnections";
import Field from "@/components/Forms/Field";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import { validatedSubmit } from "@/ui/Modal/validatedSubmit";
import Tooltip from "@/components/Tooltip/Tooltip";
import { DocLink } from "@/components/DocLink";
import Checkbox from "@/ui/Checkbox";
import VariationLabel from "@/ui/VariationLabel";
import SDKCapabilityWarning from "@/components/Features/SDKCapabilityWarning";
import Callout from "@/ui/Callout";
import Heading from "@/ui/Heading";
import Text from "@/ui/Text";
import { StopSubmit } from "@/ui/Modal/StopSubmit";
import useAutoExperiments from "@/hooks/useAutoExperiments";
import EnableAutoExperimentDialog from "@/components/AutoExperiments/EnableAutoExperimentDialog";
import { RedirectFields } from "@/components/Experiment/TabbedPage/linkedChangesDraft";
import { ShownVariation } from "@/components/Experiment/TabbedPage/ImplementationColumn";

function validateUrl(
  urlString: string,
  i18n: I18n,
): {
  isValid: boolean;
  message?: string;
} {
  try {
    const url = new URL(urlString);
    if (url.pathname.includes("*")) {
      return {
        isValid: false,
        message: i18n._(msg`Please remove any wildcards`),
      };
    }
    if (url.protocol === "http:" || url.protocol === "https:") {
      return { isValid: true };
    }

    return {
      isValid: false,
      message: i18n._(
        msg`Incomplete URL. Specify a valid URL starting with "http:// or "https://"`,
      ),
    };
  } catch (_) {
    if (!urlString.startsWith("http") && !urlString.startsWith("https")) {
      return {
        isValid: false,
        message: i18n._(
          msg`Incomplete URL. Specify a valid URL starting with "http:// or "https://"`,
        ),
      };
    }
    return { isValid: false, message: i18n._(msg`Invalid URL`) };
  }
}

const UrlRedirectModal: FC<{
  mode: "add" | "edit";
  experiment: ExperimentInterfaceStringDates;
  // As the page shows them, staged edits included.
  variations: ShownVariation[];
  urlRedirect?: RedirectFields;
  // Stages it with the page's other edits; rejects, with why, to stay open.
  stage: (redirect: RedirectFields) => Promise<void>;
  close: () => void;
  source?: string;
}> = ({ mode, experiment, variations, urlRedirect, stage, close, source }) => {
  const { t, i18n } = useLingui();
  const { data: sdkConnectionsData } = useSDKConnections();

  const hasSDKWithRedirects = getConnectionsSDKCapabilities({
    connections: sdkConnectionsData?.connections ?? [],
    project: experiment.project ?? "",
  }).includes("redirects");

  const form = useForm({
    defaultValues: {
      originUrl: urlRedirect?.urlPattern ?? "",
      // By variation, not position: the page's variations may be staged.
      destinationUrls: variations.map(
        (v) =>
          urlRedirect?.destinationURLs.find((d) => d.variation === v.id)?.url ??
          "",
      ),
      persistQueryString:
        mode === "add" ? true : !!urlRedirect?.persistQueryString,
      circularDependencyCheck: urlRedirect?.checkCircularDependencies ?? true,
    },
  });
  const {
    formState: { errors },
  } = form;

  const [redirectToggle, setRedirectToggle] = useState<boolean[]>(
    form.watch("originUrl")
      ? form.watch("destinationUrls").map((u) => !!u)
      : () => {
          const initialArray = Array(variations.length).fill(true);
          initialArray[0] = false;
          return initialArray;
        },
  );

  const { isEnabled } = useAutoExperiments();
  const [enableCrossOrigin, setEnableCrossOrigin] = useState(false);
  const onSubmit = validatedSubmit(form, async (value) => {
    const urls = {
      urlPattern: value.originUrl,
      destinationURLs: variations.map((v, i) => ({
        variation: v.id,
        url: value.destinationUrls[i] ?? "",
      })),
    };
    // As the server does, URLs that were already saved need no opt-in.
    if (
      !isEnabled("crossOriginRedirects") &&
      isCrossOriginRedirect(urls) &&
      !(urlRedirect && redirectKeepsStoredUrls(urls, urlRedirect))
    ) {
      setEnableCrossOrigin(true);
      throw new StopSubmit();
    }
    await stage({
      urlPattern: value.originUrl,
      destinationURLs: [
        ...variations.map((v, i) => ({
          variation: v.id,
          url: value.destinationUrls[i] ?? "",
        })),
        // A variation staged away keeps its destination, in case it comes back.
        ...(urlRedirect?.destinationURLs ?? []).filter(
          (d) => !variations.some((v) => v.id === d.variation),
        ),
      ],
      persistQueryString: value.persistQueryString,
      checkCircularDependencies: value.circularDependencyCheck,
    });
  });

  const handleRedirectToggle = (i: number, enabled: boolean) => {
    const newArray = [...redirectToggle];
    newArray[i] = enabled;
    if (!enabled) {
      form.setValue(`destinationUrls.${i}`, "");
    }
    setRedirectToggle(newArray);
  };

  return (
    <ModalStandard
      trackingEventModalType="url-redirect-modal"
      trackingEventModalSource={source}
      open
      close={close}
      size="lg"
      header={mode === "add" ? t`Add URL Redirects` : t`Edit URL Redirects`}
      submit={onSubmit}
      cta={t`Apply`}
      ctaEnabled={hasSDKWithRedirects}
    >
      <Box>
        <SDKCapabilityWarning
          capability="redirects"
          project={experiment.project ?? ""}
          someMessage={t`Some of your SDK Connections in this project may not support URL Redirects.`}
          noneMessage={t`None of your SDK Connections in this project support URL Redirects. Either upgrade your SDKs or add a supported SDK.`}
        />

        <Flex align="center" my="2" gap="1">
          <Box>
            <Heading color="text-high" size="sm" as="h4">
              <Trans>Original URL</Trans>
            </Heading>
          </Box>
          <Tooltip
            body={t`Currently, we support simple redirects for full URL paths. For Regex, use Feature Flags.`}
            tipPosition="top"
          />
        </Flex>

        <Field
          size="legacy"
          required
          placeholder={t`Ex: https://www.example.com/pricing`}
          containerClassName="mb-2"
          {...form.register("originUrl", {
            required: true,
            validate: {
              isValidUrl: (v) => {
                const validator = validateUrl(v, i18n);
                return validator.isValid ? true : validator.message;
              },
            },
          })}
        />
        {errors.originUrl && errors.originUrl.message && (
          <Callout status="warning" mt="3">
            {errors.originUrl.message}
          </Callout>
        )}

        <hr className="mt-4 mb-3" />
        <Box mt="3">
          <Heading color="text-high" size="sm" as="h4" mb="2">
            <Trans>Destination URLs</Trans>
          </Heading>
          {variations.map((v, i) => {
            let warning: string | JSX.Element | undefined;
            const destinationMatchesOrigin =
              !!form.watch("originUrl") &&
              form.watch(`destinationUrls.${i}`) &&
              (isURLTargeted(form.watch(`destinationUrls.${i}`), [
                {
                  include: true,
                  type: "simple",
                  pattern: form.watch("originUrl"),
                },
              ]) ||
                form.watch("originUrl") === form.watch(`destinationUrls.${i}`));
            try {
              const originUrl = new URL(form.watch("originUrl"));
              const variantUrl = new URL(form.watch(`destinationUrls.${i}`));
              const originProtocol = originUrl.protocol;
              const variantProtocol = variantUrl.protocol;
              const originHost = originUrl.host;
              const variantHost = variantUrl.host;
              if (originProtocol !== variantProtocol) {
                warning = t`Destination URL is using "${variantProtocol}" and the original URL is using "${originProtocol}"`;
              }
              if (originHost !== variantHost) {
                warning = t`Destination URL is "${variantHost}" and the original URL is "${originHost}"`;
              }
              // Check for query parameters in destination that are not in origin when base URLs match
              if (
                destinationMatchesOrigin &&
                Array.from(variantUrl.searchParams.keys()).some(
                  (k) => !originUrl.searchParams.has(k),
                )
              ) {
                warning = (
                  <Trans>
                    Destination URL has query parameters the original URL does
                    not have. See{" "}
                    <DocLink useRadix={false} docSection="url_redirects">
                      our docs
                    </DocLink>{" "}
                    for more info on how to handle this kind of redirect.
                  </Trans>
                );
              }
            } catch (e) {
              //ts-ignore
            }

            return (
              <Box mb="4" key={v.key}>
                <Flex align="center" mb="2">
                  <Box minWidth="0" flexGrow="1">
                    <VariationLabel number={i} name={v.name} size="lg" />
                  </Box>
                  <Flex align="center" ml="auto">
                    <Checkbox
                      label={
                        <Text color="text-high" weight="semibold">
                          <Trans>Redirect</Trans>
                        </Text>
                      }
                      disabled={i === 0}
                      disabledMessage={
                        i === 0 ? t`You can not edit the control` : ""
                      }
                      value={redirectToggle[i]}
                      setValue={() =>
                        handleRedirectToggle(i, !redirectToggle[i])
                      }
                    />
                  </Flex>
                </Flex>

                <Box>
                  <Field
                    size="legacy"
                    required
                    className={clsx({
                      "border-danger":
                        errors.destinationUrls?.[i] &&
                        errors.destinationUrls?.[i]?.message,
                    })}
                    disabled={
                      redirectToggle[i] !== undefined && !redirectToggle[i]
                    }
                    placeholder={
                      !redirectToggle[i]
                        ? form.watch("originUrl")
                        : t`Enter destination URL for users in this variation`
                    }
                    containerClassName="mb-2"
                    {...form.register(`destinationUrls.${i}`, {
                      required: !redirectToggle[i]
                        ? false
                        : t`Please enter a destination URL or disable 'Redirect'`,
                      validate: {
                        doesNotMatchOrigin: (_v) =>
                          !destinationMatchesOrigin ||
                          t`This destination url matches the original URL and will not result in a redirect`,
                        isValidUrl: (v) => {
                          if (!redirectToggle[i]) return true;
                          const validator = validateUrl(v, i18n);
                          return validator.isValid ? true : validator.message;
                        },
                      },
                    })}
                    value={!redirectToggle ? "" : undefined}
                  />
                  {errors.destinationUrls?.[i] &&
                    errors.destinationUrls?.[i]?.message && (
                      <div className="text-danger mt-2">
                        <FaExclamationCircle />{" "}
                        {errors.destinationUrls?.[i]?.message}
                      </div>
                    )}
                  {!errors.destinationUrls?.[i] && !!warning && (
                    <div className="text-warning-orange mt-2">
                      <FaTriangleExclamation /> {warning}
                    </div>
                  )}
                </Box>
              </Box>
            );
          })}
        </Box>
        <hr className="mt-4" />
        <Flex align="baseline" my="1">
          <Checkbox
            label={
              <Text color="text-high" weight="semibold">
                <Trans>Persist Query String</Trans>
              </Text>
            }
            description={t`Allow user's queries, such as search terms, to carry over when redirecting`}
            value={form.watch("persistQueryString")}
            setValue={(v) => form.setValue("persistQueryString", v === true)}
          />
          <Checkbox
            label={
              <Text color="text-high" weight="semibold">
                <Trans>Circular Dependency Check</Trans>
              </Text>
            }
            description={t`Make sure redirects don't conflict with any existing redirects`}
            value={form.watch("circularDependencyCheck")}
            setValue={(v) =>
              form.setValue("circularDependencyCheck", v === true)
            }
          />
        </Flex>
      </Box>
      {enableCrossOrigin ? (
        <EnableAutoExperimentDialog
          feature="crossOriginRedirects"
          project={experiment.project}
          close={() => setEnableCrossOrigin(false)}
        />
      ) : null}
    </ModalStandard>
  );
};

export default UrlRedirectModal;
