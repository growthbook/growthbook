// Expiration rules shared by the API key tables, the create/edit modal, the
// auth middleware, and the org-policy backfill, so all four agree on what
// "expired" and "non-compliant" mean.

/** How far ahead of expiry a key is surfaced as expiring soon. */
export const EXPIRING_SOON_DAYS = 7;

/**
 * Durations offered in the create modal, before the org policy caps them.
 * Starts at 1 because that is the shortest lifetime any policy can require, and
 * the most cautious choice shouldn't be the one that needs a date picker.
 */
export const EXPIRATION_PRESET_DAYS = [1, 7, 30, 60, 90, 180, 365] as const;

export type ExpirationStatus = "none" | "active" | "expiring-soon" | "expired";

/** Absent policy is `null`/`undefined`; any set value is a hard maximum in days. */
export type MaxLifetimeDays = number | null | undefined;

export type ExpiresAt = Date | string | null | undefined;

const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_DAY = 24 * MS_PER_HOUR;

export function addDays(from: Date, days: number): Date {
  return new Date(from.getTime() + days * MS_PER_DAY);
}

function toDate(expiresAt: ExpiresAt): Date | null {
  if ((expiresAt ?? null) === null) return null;
  const date =
    expiresAt instanceof Date ? expiresAt : new Date(expiresAt as string);
  // A stored value we can't parse must not read as "never expires".
  return Number.isNaN(date.getTime()) ? null : date;
}

export function getExpirationStatus(
  expiresAt: ExpiresAt,
  now: Date = new Date(),
): ExpirationStatus {
  const date = toDate(expiresAt);
  if (!date) return "none";
  if (date.getTime() <= now.getTime()) return "expired";
  if (date.getTime() <= addDays(now, EXPIRING_SOON_DAYS).getTime()) {
    return "expiring-soon";
  }
  return "active";
}

export function isExpired(
  expiresAt: ExpiresAt,
  now: Date = new Date(),
): boolean {
  return getExpirationStatus(expiresAt, now) === "expired";
}

/** The latest expiry the policy allows, or `null` when expiry isn't required. */
export function maxExpirationDate(
  maxLifetimeDays: MaxLifetimeDays,
  now: Date = new Date(),
): Date | null {
  if ((maxLifetimeDays ?? null) === null) return null;
  return addDays(now, maxLifetimeDays as number);
}

/**
 * Non-compliant covers both halves of a policy: a key with no expiry at all,
 * and one whose expiry outlives the maximum. Backfilling only the first would
 * leave a 90-day key untouched under a 30-day policy.
 */
export function violatesExpirationPolicy(
  expiresAt: ExpiresAt,
  maxLifetimeDays: MaxLifetimeDays,
  now: Date = new Date(),
): boolean {
  const max = maxExpirationDate(maxLifetimeDays, now);
  if (!max) return false;
  const date = toDate(expiresAt);
  if (!date) return true;
  return date.getTime() > max.getTime();
}

/**
 * Why a chosen expiration can't be submitted, or null when it's fine. Separate
 * from `violatesExpirationPolicy`, which asks only about policy compliance: a
 * date in the past is a bad choice under any policy, including none.
 */
export type ExpirationProblem = "required" | "past" | "too-late";

export function getExpirationProblem(
  expiresAt: ExpiresAt,
  maxLifetimeDays: MaxLifetimeDays,
  now: Date = new Date(),
  latest: Date | null = maxExpirationDate(maxLifetimeDays, now),
): ExpirationProblem | null {
  const date = toDate(expiresAt);
  if (!date) return (maxLifetimeDays ?? null) === null ? null : "required";
  if (date.getTime() <= now.getTime()) return "past";
  if (latest && date.getTime() > latest.getTime()) return "too-late";
  return null;
}

/**
 * The latest expiry an edit may set, or `null` when there's no policy. The
 * maximum runs from when the secret was issued so an edit can't stretch a key
 * past the policy, but shortening is always allowed, even for a key that is
 * already over it.
 */
export function latestEditedExpiration(
  current: ExpiresAt,
  issuedAt: ExpiresAt,
  maxLifetimeDays: MaxLifetimeDays,
  now: Date = new Date(),
): Date | null {
  if ((maxLifetimeDays ?? null) === null) return null;
  const max = maxLifetimeDays as number;
  const fromIssue = addDays(toDate(issuedAt) ?? now, max);
  // A key with no expiry gets the same grace the policy backfill would stamp.
  const kept = toDate(current) ?? addDays(now, max);
  return fromIssue > kept ? fromIssue : kept;
}

/** How long a rotated key's previous secret can stay valid, in hours. */
export const ROTATION_GRACE_PRESET_HOURS = [0, 1, 24, 168] as const;
export const MAX_ROTATION_GRACE_HOURS = 168;

export function hasActivePreviousKey(key: {
  previousKeyExpiresAt?: ExpiresAt;
}): boolean {
  return !!key.previousKeyExpiresAt && !isExpired(key.previousKeyExpiresAt);
}

/** When a rotated key's replaced secret stops working: never after the expiry it was issued with. */
export function previousKeyExpiration(
  current: ExpiresAt,
  gracePeriodHours: number,
  now: Date = new Date(),
): Date | null {
  if (!gracePeriodHours) return null;
  const graceEnd = new Date(now.getTime() + gracePeriodHours * MS_PER_HOUR);
  const expiresAt = toDate(current);
  return expiresAt && expiresAt < graceEnd ? expiresAt : graceEnd;
}

/**
 * A rotated key's new expiry: the same lifetime it had, counted from the new
 * secret, and never past the policy maximum.
 */
export function rotatedExpiration(
  current: ExpiresAt,
  issuedAt: ExpiresAt,
  maxLifetimeDays: MaxLifetimeDays,
  now: Date = new Date(),
): Date | null {
  const expiresAt = toDate(current);
  const issued = toDate(issuedAt);
  const kept =
    expiresAt && issued
      ? new Date(now.getTime() + expiresAt.getTime() - issued.getTime())
      : null;
  const max = maxExpirationDate(maxLifetimeDays, now);
  if (!max) return kept;
  return kept && kept < max ? kept : max;
}

/** Preset durations the policy still allows, longest last. */
export function allowedExpirationPresets(
  maxLifetimeDays: MaxLifetimeDays,
): number[] {
  if ((maxLifetimeDays ?? null) === null) return [...EXPIRATION_PRESET_DAYS];
  const max = maxLifetimeDays as number;
  const allowed: number[] = EXPIRATION_PRESET_DAYS.filter(
    (days) => days <= max,
  );
  // The maximum is always offered, so "the longest my organization allows" is a
  // choice rather than something to reconstruct in the date picker.
  if (allowed[allowed.length - 1] !== max) allowed.push(max);
  return allowed;
}
