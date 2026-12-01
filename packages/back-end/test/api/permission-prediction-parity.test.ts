import type { Revision } from "shared/enterprise";
import type { FeatureInterface } from "shared/types/feature";
import type { FeatureRevisionInterface } from "shared/types/feature-revision";
import {
  canCommentOnRevisionEntity,
  canLandArchiveToggle,
  canLandRevertToTarget,
  canPublishRevisionEntity,
  canReviewRevisionEntity,
  canStageArchiveDraft,
  getRolePermissions,
  holdsRevisionDestination,
  holdsSdkConnectionDraftDestination,
  Permissions,
  revisionPanelAtoms,
  RevisionModel,
} from "shared/permissions";
import type { Context } from "back-end/src/models/BaseModel";
import {
  featureReviewRights,
  genericReviewRights,
} from "back-end/src/reviews/rights";
import {
  buildOrg,
  ENVS,
  OPERATION_ORACLE,
  PERSONA_IDS,
  Persona,
} from "./permission-personas.fixture";

// Keep client-side authority predictions aligned with the endpoint oracle.

const org = buildOrg("org_prediction_parity");

// The operations a control predicts. The expectations come from the shared oracle
// in the fixture — the same entries `permission-matrix-revision-entities` drives the
// real endpoints against — so endpoint and prediction are held to one table.
type PredictedOperation =
  | "publish a draft"
  | "archive"
  | "unarchive"
  | "revert straight to published"
  | "submit a review verdict"
  | "comment on a draft"
  | "stage an archive in a new draft"
  | "stage an unarchive in a new draft"
  | "edit a draft opened by someone else"
  | "request review on a draft"
  | "discard a draft"
  | "recall a review request"
  | "reopen a discarded revision"
  | "stage a revert as a draft"
  | "rebase a draft whose base has moved"
  | "schedule a deferred publish";

const MODELS: RevisionModel[] = ["constant", "config", "saved-group"];

/**
 * The `Permissions` a persona's role produces — the very object a control holds.
 * Built straight from the role, not through a request context, so this stays a
 * pure in-process check with no database.
 */
function permissionsFor(persona: Persona, envLimited: boolean): Permissions {
  const role = envLimited ? `${persona}${"_dev"}` : persona;
  const member = org.members.find((m) => m.id === `u_${role}`);
  if (!member) throw new Error(`no fixture member for role ${role}`);
  return new Permissions(getRolePermissions(member, org, []));
}

/**
 * The entity under test, in no project. Saved Groups are list-scoped and the
 * others scalar-scoped, so both shapes are present and the helpers pick.
 */
const entity = { project: "", projects: [] as string[] };

/** A revision that changes content only — it relocates nothing. */
const inPlaceRevision = {
  target: {
    proposedChanges: [{ op: "replace" as const, path: "/value", value: "x" }],
  },
};

describe("control predictions match the endpoint oracle", () => {
  describe.each(MODELS)("%s", (model) => {
    describe.each(PERSONA_IDS)("%s", (persona) => {
      // Saved Groups hold the mirrored SavedGroup* atoms, so every persona
      // answers the same way for all three entities.
      const expected = (op: PredictedOperation) =>
        OPERATION_ORACLE[op].includes(persona);

      it("predicts publishing a draft the same way the endpoint decides it", () => {
        const permissions = permissionsFor(persona, false);
        expect(
          canPublishRevisionEntity(
            permissions,
            model,
            inPlaceRevision,
            entity,
            // A change that reaches production: the footprint the endpoint
            // derives for this draft.
            ["production"],
          ),
        ).toBe(expected("publish a draft"));
      });

      it("predicts archiving the same way the endpoint decides it", () => {
        const permissions = permissionsFor(persona, false);
        expect(
          canLandArchiveToggle(permissions, model, entity, ["production"]),
        ).toBe(expected("archive"));
      });

      it("predicts reviewing the same way the endpoint decides it", () => {
        const permissions = permissionsFor(persona, false);
        expect(
          canReviewRevisionEntity(
            permissions,
            model,
            // Judged on the revision's snapshot, which may predate a move.
            { target: { snapshot: entity } },
            entity,
          ),
        ).toBe(expected("submit a review verdict"));
      });

      it("predicts landing a revert the same way the endpoint decides it", () => {
        const permissions = permissionsFor(persona, false);
        expect(
          canLandRevertToTarget(permissions, model, entity, {}, ["production"]),
        ).toBe(expected("revert straight to published"));
      });

      // The way back out. Held next to `archive` because they are one round trip:
      // a persona passing both owns the toggle, and the delete atom must not.
      it("predicts unarchiving the same way the endpoint decides it", () => {
        const permissions = permissionsFor(persona, false);
        expect(
          canLandArchiveToggle(
            permissions,
            model,
            { ...entity, archived: true },
            ["production"],
          ),
        ).toBe(expected("unarchive"));
      });

      it("predicts commenting the same way the endpoint decides it", () => {
        const permissions = permissionsFor(persona, false);
        expect(
          canCommentOnRevisionEntity(
            permissions,
            model,
            { target: { snapshot: entity } },
            entity,
          ),
        ).toBe(expected("comment on a draft"));
      });

      // Staging is project-scoped, so a footprint reaching production must not
      // change either answer — the assertions above already pin the landing side.
      it("predicts staging an archive the same way the endpoint decides it", () => {
        const permissions = permissionsFor(persona, false);
        expect(
          canStageArchiveDraft({ permissions, model, entity, archived: true }),
        ).toBe(expected("stage an archive in a new draft"));
      });

      it("predicts staging an unarchive the same way the endpoint decides it", () => {
        const permissions = permissionsFor(persona, false);
        expect(
          canStageArchiveDraft({ permissions, model, entity, archived: false }),
        ).toBe(expected("stage an unarchive in a new draft"));
      });

      // The review page's publish panel, judged on the live entity, as the
      // entity's own page judges it. Request review, recall and discard come
      // from the server instead.
      it("predicts the review page's publish panel the way the endpoints decide it", () => {
        const atoms = revisionPanelAtoms(
          permissionsFor(persona, false),
          model,
          entity,
          ["production"],
        );
        expect({
          rebase: atoms.draft,
          stageRevert: atoms.draft || atoms.revert,
          stageArchive: atoms.draft || atoms.delete,
          cancelSchedule: atoms.cancelSchedule,
        }).toEqual({
          rebase: expected("rebase a draft whose base has moved"),
          stageRevert: expected("stage a revert as a draft"),
          stageArchive: expected("stage an archive in a new draft"),
          cancelSchedule: expected("schedule a deferred publish"),
        });
      });
    });
  });
});

/**
 * The review page asks the server what to offer. The view computes each right
 * with the helper its endpoint calls, and the endpoints are held to this oracle
 * by the permission matrix, so a change on either side fails here or there.
 */
describe("the review view's rights match the endpoint oracle", () => {
  // Someone else's work, in review, changing a value in place.
  const author = "u_admin";
  const expectedRights = (persona: Persona) => {
    const may = (op: PredictedOperation) =>
      OPERATION_ORACLE[op].includes(persona);
    return {
      canApprove: may("submit a review verdict"),
      canRequestChanges: may("submit a review verdict"),
      canComment: may("comment on a draft"),
      canRequestReview: may("request review on a draft"),
      canRecall: may("recall a review request"),
      canDiscard: may("discard a draft"),
      canReopen: may("reopen a discarded revision"),
      canEditTitle: may("edit a draft opened by someone else"),
      canEditDescription: may("edit a draft opened by someone else"),
    };
  };
  // The persona's own request, without the models a full context opens.
  const contextFor = (persona: Persona) =>
    ({
      org,
      userId: `u_${persona}`,
      actorId: `u_${persona}`,
      keyActingAsItself: null,
      teams: [],
      environments: [...ENVS],
      permissions: permissionsFor(persona, false),
      hasPremiumFeature: () => true,
      authorRightsAllow: () => true,
    }) as unknown as Context;

  describe.each(MODELS)("%s", (model) => {
    const revision = {
      id: "rev_parity",
      authorId: author,
      contributors: [author],
      status: "pending-review",
      reviews: [],
      activityLog: [],
      target: {
        type: model,
        id: "ent_parity",
        snapshot: { id: "ent_parity", ...entity },
        proposedChanges: inPlaceRevision.target.proposedChanges,
      },
    } as unknown as Revision;

    it.each(PERSONA_IDS)("%s", async (persona) => {
      expect(await genericReviewRights(contextFor(persona), revision)).toEqual(
        expectedRights(persona),
      );
    });
  });

  describe("feature", () => {
    const feature = {
      id: "flag_parity",
      organization: org.id,
      project: "",
      version: 1,
      archived: false,
      defaultValue: "false",
      valueType: "boolean",
      owner: "",
      rules: [],
      environmentSettings: {
        dev: { enabled: true, rules: [] },
        production: { enabled: true, rules: [] },
      },
    } as unknown as FeatureInterface;
    const live = {
      organization: org.id,
      featureId: feature.id,
      version: 1,
      baseVersion: 0,
      status: "published",
      defaultValue: "false",
      rules: [],
      environmentsEnabled: { dev: true, production: true },
      createdBy: { type: "dashboard", id: author, name: "", email: "" },
    } as unknown as FeatureRevisionInterface;
    const draft = {
      ...live,
      version: 2,
      baseVersion: 1,
      status: "pending-review",
      contributors: [author],
      rules: [
        {
          id: "fr_parity",
          type: "force",
          value: "true",
          description: "",
          enabled: true,
          condition: "",
          environments: ["production"],
        },
      ],
    } as unknown as FeatureRevisionInterface;

    it.each(PERSONA_IDS)("%s", async (persona) => {
      expect(
        await featureReviewRights(contextFor(persona), feature, draft, {
          live,
          base: live,
        }),
      ).toEqual(expectedRights(persona));
    });
  });
});

/**
 * The env-scoped half. Publish, revert and delete are environment-scoped atoms,
 * so a persona limited to `dev` must be predicted as refused for a change that
 * reaches production and permitted for one that stays in dev. Getting this wrong
 * in either direction is the "footprint measured against the wrong thing" class.
 */
describe("control predictions respect the environment footprint", () => {
  const envScoped: Persona[] = ["publisher", "deleter", "reverter"];

  describe.each(envScoped)("%s limited to dev", (persona) => {
    const permissions = permissionsFor(persona, true);

    it("is refused for a change reaching production", () => {
      const reaching = {
        publish: canPublishRevisionEntity(
          permissions,
          "constant",
          inPlaceRevision,
          entity,
          ["production"],
        ),
        archive: canLandArchiveToggle(permissions, "constant", entity, [
          "production",
        ]),
        revert: canLandRevertToTarget(permissions, "constant", entity, {}, [
          "production",
        ]),
      };
      expect(reaching).toEqual({
        publish: false,
        archive: false,
        revert: false,
      });
    });

    it("is permitted for the same change confined to dev", () => {
      const confined = {
        publish: canPublishRevisionEntity(
          permissions,
          "constant",
          inPlaceRevision,
          entity,
          ["dev"],
        ),
        archive: canLandArchiveToggle(permissions, "constant", entity, ["dev"]),
        revert: canLandRevertToTarget(permissions, "constant", entity, {}, [
          "dev",
        ]),
      };
      expect(confined).toEqual({
        publish: persona === "publisher",
        archive: persona === "deleter",
        revert: persona === "reverter",
      });
    });

    // Staging publishes nothing, so the restriction is inapplicable rather than
    // inert: a dev-limited deleter may still PROPOSE an archive that would reach
    // production, and only the landing above stops it.
    it("stages an archive regardless of the restriction", () => {
      expect(
        canStageArchiveDraft({
          permissions,
          model: "constant",
          entity,
          archived: true,
        }),
      ).toBe(persona === "deleter");
    });
  });
});

/**
 * The destination half, which is where the last two rounds' front-end findings
 * were. Landing a draft is a publish wherever it lands, so a relocating draft
 * takes the PUBLISH atom in the destination — not whichever narrow atom carried
 * the source side. A reverter or deleter must therefore be refused the
 * destination even though they may land the change in place.
 */
describe("a relocating draft is predicted against the destination", () => {
  const movesToOther = {
    target: {
      proposedChanges: [
        { op: "replace" as const, path: "/project", value: "prj_other" },
      ],
    },
  };

  it("asks for publish in the destination, whatever carried the source", () => {
    const held = Object.fromEntries(
      (["publisher", "reverter", "deleter", "editor", "full"] as Persona[]).map(
        (persona) => [
          persona,
          holdsRevisionDestination(
            permissionsFor(persona, false),
            "constant",
            "publish",
            movesToOther,
            entity,
            ["production"],
          ),
        ],
      ),
    );
    // Exactly the personas holding the publish atom, and no others.
    expect(held).toEqual({
      publisher: true,
      reverter: false,
      deleter: false,
      editor: true,
      full: true,
    });
  });

  it("passes vacuously when the revision relocates nothing", () => {
    expect(
      holdsRevisionDestination(
        permissionsFor("reverter", false),
        "constant",
        "publish",
        inPlaceRevision,
        entity,
        ["production"],
      ),
    ).toBe(true);
  });
});

/**
 * An SDK connection keeps its Projects and environment inside the draft's
 * settings object, where the generic destination check reads no move. The
 * server asks for `manageSDKConnections` where the draft leaves the connection
 * when it applies it; the control has to predict the same.
 */
describe("an SDK connection draft is predicted against where it lands", () => {
  // Manages SDK connections in prj_a only.
  const inProjectA = new Permissions({
    global: {
      permissions: {},
      limitAccessByEnvironment: false,
      environments: [],
    },
    projects: {
      prj_a: {
        permissions: { manageSDKConnections: true },
        limitAccessByEnvironment: false,
        environments: [],
      },
    },
  });
  const live = { projects: ["prj_a"], environment: "production" };
  const draftTo = (settings: { projects: string[]; environment: string }) => ({
    target: {
      snapshot: { sdkConnection: live },
      proposedChanges: [
        { op: "replace" as const, path: "/sdkConnection", value: settings },
      ],
    },
  });

  it("holds a draft that leaves the connection where it is", () => {
    expect(
      holdsSdkConnectionDraftDestination(inProjectA, live, draftTo(live)),
    ).toBe(true);
  });

  it("refuses a draft that moves it to a Project the user can't manage", () => {
    expect(
      holdsSdkConnectionDraftDestination(
        inProjectA,
        live,
        draftTo({ projects: ["prj_b"], environment: "production" }),
      ),
    ).toBe(false);
  });

  it("refuses a draft that adds such a Project alongside its own", () => {
    expect(
      holdsSdkConnectionDraftDestination(
        inProjectA,
        live,
        draftTo({ projects: ["prj_a", "prj_b"], environment: "production" }),
      ),
    ).toBe(false);
  });

  it("holds when there is no draft to land", () => {
    expect(holdsSdkConnectionDraftDestination(inProjectA, live, null)).toBe(
      true,
    );
  });
});

describe("metric creation permission atoms", () => {
  it.each([
    [true, false],
    [false, true],
    [false, false],
    [true, true],
  ])(
    "keeps legacy=%s and fact=%s independent",
    (createMetrics, manageFactMetrics) => {
      const permissions = new Permissions({
        global: {
          permissions: { createMetrics, manageFactMetrics },
          limitAccessByEnvironment: false,
          environments: [],
        },
        projects: {},
      });
      expect(permissions.canCreateMetric({ projects: ["prj_web"] })).toBe(
        createMetrics,
      );
      expect(permissions.canCreateFactMetric({ projects: ["prj_web"] })).toBe(
        manageFactMetrics,
      );
    },
  );
});
