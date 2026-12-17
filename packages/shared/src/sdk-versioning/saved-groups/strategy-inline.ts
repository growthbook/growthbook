import { OrganizationInterface } from "shared/types/organization";
import { GroupMap } from "shared/types/saved-group";
import {
  getSavedGroupValueType,
  getTypedSavedGroupValues,
  NodeHandler,
  recursiveWalk,
} from "../../util";
// Inlining builds the same conditions as v1, then rewrites them below.
import {
  createV1SavedGroupsOperatorHandler,
  createV1Condition,
} from "./strategy-references-v1";
import { SavedGroupPayloadStrategy } from "./types";
import { andConditionsInto } from "./walk";

/** The value operator each reference operator becomes when inlined. */
const savedGroupOperatorReplacements = {
  $inGroup: "$in",
  $notInGroup: "$nin",
};

const operatorPairs = Object.entries(savedGroupOperatorReplacements);

function createInGroupOperatorHandler(
  groupMap: GroupMap,
  organization: Pick<OrganizationInterface, "settings">,
): NodeHandler {
  return ([key, value], object) => {
    if (!key.startsWith("$") && value && typeof value === "object") {
      // Different array elements can satisfy each $in, so keep the checks separate.
      for (const [reference, operator] of operatorPairs) {
        if (reference in value && operator in value) {
          const groupId = value[reference];
          delete value[reference];
          andConditionsInto(object, [{ [key]: { [reference]: groupId } }]);
        }
      }
      return;
    }

    if (key === "$inGroup" || key === "$notInGroup") {
      const group = groupMap.get(value);

      const values = group
        ? getTypedSavedGroupValues(
            group.values || [],
            getSavedGroupValueType(group, organization),
          )
        : [];
      const operator = savedGroupOperatorReplacements[key];
      delete object[key];

      if (operator in object) {
        // Value predicates can't use $and, so double negation gives the extra check its own scope.
        const extra: Record<string, unknown> = { [operator]: values };
        if ("$not" in object) extra.$not = object.$not;
        object.$not = { $not: extra };
      } else {
        object[operator] = values;
      }
    }
  };
}

/**
 * Builds the strategy that puts each group's values directly into the
 * conditions. The payload has no `savedGroups` field, so the SDK never looks
 * anything up.
 */
export function createInlineStrategy(
  groupMap: GroupMap,
  organization: OrganizationInterface,
): SavedGroupPayloadStrategy {
  return {
    format: "inline",
    groupMap,
    createCondition: ({ groupId, include }) => {
      const group = groupMap.get(groupId);
      if (!group) return null;
      return createV1Condition({ groupId, group, include });
    },
    createSavedGroupsOperatorHandler: () =>
      createV1SavedGroupsOperatorHandler(groupMap),
    finalizeCondition: (condition) =>
      recursiveWalk(
        condition,
        createInGroupOperatorHandler(groupMap, organization),
      ),
    buildSavedGroupsPayload: () => undefined,
  };
}
