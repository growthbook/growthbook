import { createHmac } from "node:crypto";
import { hasSuperAdminPermission } from "shared/permissions";
import { Request, Response } from "express";
import { OrganizationInterface } from "shared/types/organization";
import { UserInterface } from "shared/types/user";
import {
  NPS_CATEGORY_META,
  NPS_MAX_FEEDBACK_LENGTH,
  npsCategoryOf,
} from "shared/nps";
import {
  NpsDisposition,
  NpsResponseBody,
  npsResponseBodyValidator,
} from "shared/validators";
import type { KnownBlock } from "@slack/types";
import { IS_CLOUD, NPS_SLACK_WEBHOOK } from "back-end/src/util/secrets";
import { logger } from "back-end/src/util/logger";
import { sendSlackMessage } from "back-end/src/events/handlers/slack/slack-event-handler-utils";
import {
  escapeSlackMrkdwn,
  truncateSlackText,
} from "back-end/src/util/slack.util";
import { postNpsResponseToLicenseServer } from "back-end/src/enterprise/licenseUtil";
import { AuthRequest } from "back-end/src/types/AuthRequest";
import { usingOpenId } from "back-end/src/services/auth";
import { findOrganizationsByMemberId } from "back-end/src/models/OrganizationModel";
import {
  addMemberFromSSOConnection,
  findVerifiedOrgsForNewUser,
  getContextFromReq,
  isOrgScopedLogin,
  validateLoginMethod,
} from "back-end/src/services/organizations";
import {
  createUser,
  disableMfa,
  enableMfa,
  getUserByEmail,
  getUserById,
  setMfaRecoveryCodes,
  startMfaEnrollment,
  updateUser,
} from "back-end/src/models/UserModel";
import {
  assertMfaCode,
  encryptMfaSecret,
  generateRecoveryCodes,
  replaceLocalSessions,
} from "back-end/src/services/mfa";
import {
  base32Encode,
  generateTotpSecret,
  getOtpauthUrl,
} from "back-end/src/util/totp";
import {
  getUserLoginPropertiesFromRequest,
  verifyPassword,
} from "back-end/src/services/users";
import { getFeature } from "back-end/src/models/FeatureModel";
import { getExperimentById } from "back-end/src/models/ExperimentModel";
import { findRecentAuditByUserIdAndOrganization } from "back-end/src/models/AuditModel";
import { NotFoundError } from "back-end/src/util/errors";
import { recordUserLogin } from "back-end/src/models/UserLoginModel";

function isValidWatchEntityType(type: string): boolean {
  if (type === "experiment" || type === "feature") {
    return true;
  } else {
    return false;
  }
}
export async function getHistoryByUser(req: AuthRequest<null>, res: Response) {
  const { org, userId } = getContextFromReq(req);
  const events = await findRecentAuditByUserIdAndOrganization(userId, org.id);
  res.status(200).json({
    status: 200,
    events,
  });
}

// Pylon doesn't do any identity verification, so this hashes a user's email with a secret
// to prevent bad actors trying to impersonate our users or get access to their data.
function createPylonHmacHash(email: string) {
  const secretBytes = Buffer.from(
    process.env.PYLON_VERIFICATION_SECRET || "",
    "hex",
  );
  return createHmac("sha256", secretBytes).update(email).digest("hex");
}

export async function getUser(req: AuthRequest, res: Response) {
  // If using SSO, auto-create users in Mongo who we don't recognize yet
  if (!req.userId && usingOpenId()) {
    let agreedToTerms = false;
    if (IS_CLOUD) {
      // we know if they agreed to terms if they are using Cloud SSO
      agreedToTerms = true;
    }
    const user = await createUser({
      name: req.name || "",
      email: req.email,
      password: "",
      verified: req.verified,
      agreedToTerms,
    });
    req.userId = user.id;
    req.currentUser = user;
    // The login callback ran before this user existed, so it recorded nothing
    await recordUserLogin(user.id, getUserLoginPropertiesFromRequest(req));
  }

  if (!req.userId) {
    throw new Error("Must be logged in");
  }

  const userId = req.userId;

  // List of all organizations the user belongs to
  const orgs = await findOrganizationsByMemberId(userId);

  // If the user is not in an organization yet and is using SSO
  // Check to see if they should be auto-added to one based on their email domain
  if (!orgs.length) {
    const autoOrg = await addMemberFromSSOConnection(req);
    if (autoOrg) {
      orgs.push(autoOrg);
    }
  }

  // Filter out orgs that the user can't log in to
  let lastError = "";
  const validOrgs = orgs.filter((org) => {
    try {
      validateLoginMethod(org, req);
      return true;
    } catch (e) {
      lastError = e.message;
      return false;
    }
  });

  // If all of a user's orgs were filtered out, throw an error
  // An SSO login gets onboarding instead, so it can still accept an invite or see a pending request
  if (orgs.length && !validOrgs.length && !isOrgScopedLogin(req)) {
    // Name the required connection so the app can switch the user to it in one click
    const ssoConnectionId = orgs
      .map((org) => org.restrictLoginMethod)
      .find((id) => id && !id.startsWith("vercel:"));
    if (IS_CLOUD && ssoConnectionId) {
      return res.status(403).json({
        status: 403,
        message: "Your organization requires you to log in with Enterprise SSO",
        code: "sso_required",
        details: { ssoConnectionId },
      });
    }
    throw new Error(lastError || "Must log in with SSO");
  }

  return res.status(200).json({
    status: 200,
    userId: userId,
    userName: req.name,
    email: req.email,
    pylonHmacHash: createPylonHmacHash(req.email),
    superAdmin: req.superAdmin ?? false,
    // Only the date is sent: the client uses it for the re-survey window, and
    // nothing reads the status, so it stays server-side.
    npsSurveyAt: req.currentUser?.npsSurveyAt?.toISOString(),
    // The survey's tenure gate needs the account's own date, not the
    // org-membership date on ExpandedMember, which is re-stamped on every join.
    accountCreatedAt: req.currentUser?.dateCreated?.toISOString(),
    // Whether this deployment can deliver a response at all. A boolean only —
    // the webhook URL is a post-to-channel capability and must not reach the
    // client.
    npsSurveyEnabled: !!NPS_SLACK_WEBHOOK,
    mfaEnabled: !!req.currentUser?.mfaEnabled,
    mfaRecoveryCodesRemaining: req.currentUser?.mfaRecoveryCodes?.length ?? 0,
    // Lets the app mirror the server's MFA rules instead of guessing from its own env
    mfaSession: !!req.mfa,
    mfaManagedByIdp: usingOpenId(),
    organizations: validOrgs.map((org) => {
      return {
        id: org.id,
        name: org.name,
      };
    }),
  });
}

async function getMfaUser(req: AuthRequest) {
  if (usingOpenId()) {
    throw new Error("Your identity provider manages MFA for this account.");
  }
  const user = req.userId ? await getUserById(req.userId) : null;
  if (!user) throw new Error("Must be logged in");
  return user;
}

export async function postMfaSetup(req: AuthRequest, res: Response) {
  const user = await getMfaUser(req);
  if (user.mfaEnabled) {
    throw new Error("MFA is already turned on for your account.");
  }
  const secret = generateTotpSecret();
  await startMfaEnrollment(user.id, encryptMfaSecret(secret));
  res.status(200).json({
    status: 200,
    secret: base32Encode(secret),
    otpauthUrl: getOtpauthUrl(secret, user.email),
  });
}

// A stolen session alone can't change MFA or spend the login's code attempts
async function assertCurrentPassword(
  user: UserInterface,
  currentPassword: unknown,
) {
  if (
    typeof currentPassword !== "string" ||
    !(await verifyPassword(user, currentPassword))
  ) {
    throw new Error("Current password is incorrect");
  }
}

export async function postMfaEnable(
  req: AuthRequest<{ mfaCode: unknown; currentPassword: unknown }>,
  res: Response,
) {
  const user = await getMfaUser(req);
  if (user.mfaEnabled) {
    throw new Error("MFA is already turned on for your account.");
  }
  if (!user.mfaSecret) throw new Error("Start MFA setup first.");
  await assertCurrentPassword(user, req.body.currentPassword);
  await assertMfaCode(user, req.body.mfaCode);
  const { codes, hashes } = generateRecoveryCodes();
  if (!(await enableMfa(user.id, user.mfaSecret, hashes))) {
    throw new Error("MFA setup was restarted elsewhere. Start again.");
  }
  const token = await replaceLocalSessions(req as Request, res, user, true);
  res.status(200).json({ status: 200, recoveryCodes: codes, token });
}

export async function postMfaRecoveryCodes(
  req: AuthRequest<{ mfaCode: unknown; currentPassword: unknown }>,
  res: Response,
) {
  const user = await getMfaUser(req);
  if (!user.mfaEnabled) {
    throw new Error("MFA is not turned on for your account.");
  }
  await assertCurrentPassword(user, req.body.currentPassword);
  await assertMfaCode(user, req.body.mfaCode);
  const { codes, hashes } = generateRecoveryCodes();
  await setMfaRecoveryCodes(user.id, hashes);
  res.status(200).json({ status: 200, recoveryCodes: codes });
}

export async function postMfaDisable(
  req: AuthRequest<{ mfaCode: unknown; currentPassword: unknown }>,
  res: Response,
) {
  const user = await getMfaUser(req);
  if (!user.mfaEnabled) {
    throw new Error("MFA is not turned on for your account.");
  }
  const orgs = await findOrganizationsByMemberId(user.id);
  if (orgs.some((org) => org.requireMFA)) {
    throw new Error(
      "An organization you belong to requires MFA, so it can't be turned off.",
    );
  }
  await assertCurrentPassword(user, req.body.currentPassword);
  await assertMfaCode(user, req.body.mfaCode);
  await disableMfa(user.id);
  const token = await replaceLocalSessions(req as Request, res, user, false);
  res.status(200).json({ status: 200, token });
}

export async function putUserName(
  req: AuthRequest<{ name: string }>,
  res: Response,
) {
  const { name } = req.body;
  const { userId } = getContextFromReq(req);

  try {
    await updateUser(userId, { name });
    res.status(200).json({
      status: 200,
    });
  } catch (e) {
    res.status(400).json({
      status: 400,
      message: e.message || "An error occurred",
    });
  }
}

// Slack rejects a section block whose text exceeds 3000 characters.
const SLACK_SECTION_TEXT_LIMIT = 3000;

async function sendNpsResponseToSlack({
  score,
  feedback,
  email,
  disposition,
  preview,
}: {
  score: number;
  feedback: string;
  email: string;
  disposition?: NpsDisposition;
  preview?: boolean;
}): Promise<void> {
  // Bands and the sentiment colour come from shared so the Slack message can't
  // disagree with the category the front-end reports in telemetry.
  const { label: category, slackColor: color } =
    NPS_CATEGORY_META[npsCategoryOf(score)];

  const safeFeedback = escapeSlackMrkdwn(
    feedback.slice(0, NPS_MAX_FEEDBACK_LENGTH),
  );
  const header = `*NPS ${score}/10 · ${category}*`;
  const fullText = safeFeedback
    ? `${header}\n> ${safeFeedback.replace(/\n/g, "\n> ")}`
    : header;
  // Clamp so escape expansion can't push the block past Slack's limit and get
  // the whole message rejected.
  const sectionText = truncateSlackText(fullText, SLACK_SECTION_TEXT_LIMIT);

  // A "submitted" score is the norm, so only the other exits are called out —
  // a score with no comment reads differently when the survey was abandoned.
  // Staff previews are labelled so they're never mistaken for real feedback.
  const notes = [
    disposition && disposition !== "submitted" ? disposition : "",
    preview ? "preview" : "",
  ].filter(Boolean);
  const exitNote = notes.length ? `   ·   ${notes.join("   ·   ")}` : "";

  // The email is user-controlled in SSO/SCIM deployments, so escape it too —
  // otherwise it's the one field that could smuggle a `<!channel>` ping past
  // the escaping applied to the feedback beside it.
  const safeEmail = escapeSlackMrkdwn(email);

  const blocks: KnownBlock[] = [
    {
      type: "section",
      text: {
        type: "mrkdwn",
        text: sectionText,
      },
    },
    {
      type: "context",
      elements: [
        {
          type: "mrkdwn",
          text: `:bust_in_silhouette:  ${safeEmail}${exitNote}`,
        },
      ],
    },
  ];

  // Delegate transport to the shared Slack sender (timeout, ok-check, and
  // error logging live there); this builder only owns the message shape.
  await sendSlackMessage(
    {
      attachments: [
        {
          color,
          // Notification-only fallback; not shown in-channel.
          fallback: `NPS ${score}/10 (${category}) from ${safeEmail}${exitNote}`,
          blocks,
        },
      ],
    },
    NPS_SLACK_WEBHOOK,
  );
}

export async function postNpsResponse(
  req: AuthRequest<NpsResponseBody>,
  res: Response,
) {
  const parsed = npsResponseBodyValidator.safeParse(req.body);
  if (!parsed.success) {
    // Log it: a client/server contract drift would otherwise be invisible and
    // look exactly like "nobody is responding to the survey".
    logger.warn(
      { issues: parsed.error.issues },
      "Rejected malformed NPS response",
    );
    return res.status(400).json({
      status: 400,
      message: "Invalid NPS response",
    });
  }
  const { status, score, feedback, disposition, preview } = parsed.data;

  const { userId } = getContextFromReq(req);

  // `preview` decides whether this response consumes the caller's re-survey
  // window, so it can't be trusted from the body — otherwise any caller could
  // set it and replay forever without recording state. Staff only.
  const isPreview =
    preview === true && hasSuperAdminPermission(req.superAdmin, "view");

  // A preview still forwards to Slack so the path stays testable, but must not
  // consume the previewer's own window.
  if (!isPreview) {
    await updateUser(userId, {
      npsSurveyStatus: status,
      npsSurveyAt: new Date(),
    });
  }

  // The webhook is the whole gate here: no webhook, nowhere to forward. Feedback
  // text only rides an explicit "submitted" exit, matching the client. The 90-day
  // window is a display concern, so every response that arrives is forwarded.
  // Fire-and-forget — a Slack failure must never affect the user's request.
  if (status === "responded" && score !== undefined && NPS_SLACK_WEBHOOK) {
    void sendNpsResponseToSlack({
      score,
      feedback: disposition === "submitted" ? (feedback ?? "").trim() : "",
      email: req.email,
      disposition,
      preview: isPreview,
    });
  }

  if (IS_CLOUD && status === "responded" && score !== undefined && !isPreview) {
    postNpsResponseToLicenseServer({
      email: req.email,
      score,
      feedback: disposition === "submitted" ? (feedback ?? "").trim() : "",
      respondedAt: new Date().toISOString(),
    }).catch((e) => {
      logger.error(e, "Failed to forward NPS response to license server");
    });
  }

  res.status(200).json({
    status: 200,
  });
}

export async function postWatchItem(
  req: AuthRequest<null, { type: string; id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { org, userId } = context;
  const { type, id } = req.params;
  let item;

  if (!isValidWatchEntityType(type)) {
    return res.status(400).json({
      status: 400,
      message:
        "Invalid entity type. Type must be either experiment or feature.",
    });
  }

  if (type === "feature") {
    item = await getFeature(context, id);
  } else if (type === "experiment") {
    item = await getExperimentById(context, id);
    if (item && item.organization !== org.id) {
      res.status(403).json({
        status: 403,
        message: "You do not have access to this experiment",
      });
      return;
    }
  }
  if (!item) {
    throw new NotFoundError(`Could not find ${type}`);
  }

  await context.models.watch.upsertWatch({
    userId,
    item: id,
    type: type === "experiment" ? "experiments" : "features", // Pluralizes entity type for the Watch model,
  });

  return res.status(200).json({
    status: 200,
  });
}

export async function postUnwatchItem(
  req: AuthRequest<null, { type: string; id: string }>,
  res: Response,
) {
  const context = getContextFromReq(req);
  const { userId } = context;
  const { type, id } = req.params;

  if (!isValidWatchEntityType(type)) {
    return res.status(400).json({
      status: 400,
      message:
        "Invalid entity type. Type must be either experiment or feature.",
    });
  }

  try {
    await context.models.watch.deleteWatchedByEntity({
      userId,
      type: type === "experiment" ? "experiments" : "features", // Pluralizes entity type for the Watch model
      item: id,
    });

    return res.status(200).json({
      status: 200,
    });
  } catch (e) {
    res.status(400).json({
      status: 400,
      message: e.message,
    });
  }
}

export async function getRecommendedOrgs(req: AuthRequest, res: Response) {
  const { email } = req;
  const user = await getUserByEmail(email);
  if (!user?.verified) {
    return res.status(200).json({
      message: "no verified user found",
    });
  }
  const orgs = await findVerifiedOrgsForNewUser(email, req);

  // Filter out orgs that the user is already a member of
  const joinableOrgs = orgs?.filter((org) => {
    return !org.members.find((m) => m.id === user.id);
  });

  if (joinableOrgs) {
    return res.status(200).json({
      organizations: joinableOrgs.map((org: OrganizationInterface) => {
        const currentUserIsPending = !!org?.pendingMembers?.find(
          (m) => m.id === user.id,
        );
        return {
          id: org.id,
          name: org.name,
          members: org?.members?.length || 0,
          currentUserIsPending,
        };
      }),
    });
  }
  res.status(200).json({
    message: "no org found",
  });
}
