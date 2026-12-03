import { useEffect, useState } from "react";
import { Box } from "@radix-ui/themes";
import { FeatureInterface } from "shared/types/feature";
import { expandSparseToFull, stripDefaultsForSparse } from "shared/util";
import { formatJSON } from "@/services/features";
import ModalStandard from "@/ui/Modal/Patterns/ModalStandard";
import FlagValuesFields from "./FlagValuesFields";
import { repairVariationValues } from "./variationValues";

type FlagValuesResult = {
  values: Record<string, string>;
  sparse: boolean;
};

export default function FlagValuesModal({
  feature,
  variations,
  initialValues,
  initialSparse,
  sparseEligible,
  configBackingOptionKeys,
  focusVariationId,
  close,
  apply,
}: {
  feature: FeatureInterface;
  variations: { id: string; name: string; index: number }[];
  initialValues: Record<string, string>;
  initialSparse: boolean;
  sparseEligible: boolean;
  configBackingOptionKeys?: string[];
  focusVariationId: string;
  close: () => void;
  apply: (result: FlagValuesResult) => void;
}) {
  // A value stored compact opens expanded in the editor.
  const [formatted] = useState(() =>
    Object.fromEntries(
      Object.entries(initialValues).map(([id, v]) => [id, formatJSON(v) ?? v]),
    ),
  );
  const [values, setValues] = useState(formatted);
  const [sparse, setSparse] = useState(initialSparse);

  // The editor mounts lazily, so retry until its input exists.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    let tries = 0;
    const tryFocus = () => {
      const row = document.getElementById(`flag-values-${focusVariationId}`);
      const field = row?.querySelector<HTMLElement>(
        // A switch keeps a checkbox of its own, out of sight.
        "textarea, input:not([type='hidden']):not([type='checkbox']):not([type='radio']), [contenteditable='true']",
      );
      if (field && document.activeElement !== field) {
        row?.scrollIntoView({ block: "center" });
        field.focus();
      }
      if (document.activeElement !== field && ++tries < 20)
        timer = setTimeout(tryFocus, 100);
    };
    timer = setTimeout(tryFocus, 100);
    return () => clearTimeout(timer);
  }, [focusVariationId]);

  // Rewrites every value, like the rule editors.
  const toggleSparse = (checked: boolean) => {
    setValues((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([id, v]) => [
          id,
          checked
            ? stripDefaultsForSparse(v, feature.defaultValue)
            : expandSparseToFull(v, feature.defaultValue),
        ]),
      ),
    );
    setSparse(checked);
  };

  // Repair loose values in place, then ask for a second apply, so nothing
  // lands that the user hasn't seen.
  const submit = () => {
    const { repaired } = repairVariationValues(
      feature,
      variations,
      (id) => values[id],
      undefined,
      sparse ? feature.defaultValue : null,
    );
    if (Object.keys(repaired).length) {
      setValues((prev) => ({ ...prev, ...repaired }));
      throw new Error(
        "We fixed some errors in the values. If they look correct, apply again.",
      );
    }
    // Untouched values go back as stored, so formatting alone isn't a change.
    apply({
      values: Object.fromEntries(
        Object.entries(values).map(([id, v]) => [
          id,
          v === formatted[id] ? initialValues[id] : v,
        ]),
      ),
      sparse,
    });
  };

  return (
    <ModalStandard
      trackingEventModalType="edit-flag-values"
      open={true}
      close={close}
      header={`Edit ${feature.id} values`}
      submit={submit}
      cta="Apply"
      size="lg"
    >
      <Box pt="2">
        <FlagValuesFields
          feature={feature}
          valueType={feature.valueType}
          variations={variations}
          values={values}
          setValue={(id, next) =>
            setValues((prev) => ({ ...prev, [id]: next }))
          }
          sparse={sparse}
          setSparse={sparseEligible ? toggleSparse : undefined}
          configBackingOptionKeys={configBackingOptionKeys}
        />
      </Box>
    </ModalStandard>
  );
}
