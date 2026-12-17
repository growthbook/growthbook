/** Below this width the sidebar becomes a drawer. */
export const NARROW_LAYOUT_BREAKPOINT_PX = 1180;

/**
 * From this width the Settings nav is a column; narrower, it's
 * SettingsJumpMenu, at the page's top. Keep in sync with global.scss.
 */
export const SETTINGS_NAV_MIN_WIDTH_PX = 1024;

export const SETTINGS_WIDE_MIN_PAGE_AREA_PX = 1012;

// Below 1024px there's too little room beside the AI panel, so it covers the
// window.
export const AGENT_PANEL_OVERLAY_QUERY = "(max-width: 1023px)";

// Phones and phablets get the phone layouts. The SCSS uses 767px too.
export const PHONE_QUERY = "(max-width: 767px)";

// An actual phone or phablet, not a narrow browser window.
export const TOUCH_PHONE_QUERY = `${PHONE_QUERY} and (hover: none)`;

// A phone proper: the title's buttons take a full-width row of their own.
export const SMALL_PHONE_QUERY = "(max-width: 479px)";

// Where an in-page link lands, just under the pinned tab bar.
export const SCROLL_MARGIN_UNDER_TABS =
  "calc(var(--tabs-bottom) + var(--space-1))";
