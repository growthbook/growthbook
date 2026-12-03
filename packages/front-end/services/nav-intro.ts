// Per browser, not per user: the first person to see it on a shared browser
// sees it for the next. In localStorage, not a cookie: Safari expires a
// script-set cookie after seven days.
export const NAV_INTRO_KEY = "gb_nav_intro_seen";
// Accounts created from this moment on never saw the old navigation.
export const NAV_INTRO_ACCOUNT_CUTOFF = "2026-11-19T00:00:00.000Z";

// An unknown or unreadable date counts as an old account.
export function accountPredatesNewNav(
  accountCreatedAt: string | undefined,
): boolean {
  const created = Date.parse(accountCreatedAt ?? "");
  if (Number.isNaN(created)) return true;
  return created < Date.parse(NAV_INTRO_ACCOUNT_CUTOFF);
}

// A browser that blocks storage counts as having seen it. It could never
// record the intro, so the intro would open on every load.
export function hasSeenNavIntro(): boolean {
  try {
    return localStorage.getItem(NAV_INTRO_KEY) !== null;
  } catch {
    return true;
  }
}

// Whether the intro still opens for this person in this browser.
export function isNavIntroDue(accountCreatedAt: string | undefined): boolean {
  return !hasSeenNavIntro() && accountPredatesNewNav(accountCreatedAt);
}

// The stored mark stops being a sign that the intro is on screen the moment it
// opens, so this page load remembers that it opened.
let openedThisLoad = false;

// Called as the intro opens, not as it closes: a reload, a second tab or a
// closed tab must not bring it back.
export function markNavIntroSeen(): void {
  openedThisLoad = true;
  try {
    localStorage.setItem(NAV_INTRO_KEY, "1");
  } catch {
    // Storage is blocked, and hasSeenNavIntro already says seen.
  }
}

// Whether the intro is this page load's one prompt: open already, or about to.
export function navIntroClaimsThisLoad(
  accountCreatedAt: string | undefined,
): boolean {
  return openedThisLoad || isNavIntroDue(accountCreatedAt);
}
