/** Canonical product contact addresses and brand line for Guardentra. */

/**
 * The brand slogan (owner, 30 Dec 2026): "Guardentra: where trust meets intelligence".
 * BRAND_SLOGAN stands beside the name, BRAND_LINE is the whole line. index.html carries
 * its own copy; src/tests/brandSlogan.test.tsx keeps it equal.
 */
export const BRAND_SLOGAN = 'Where trust meets intelligence';
export const BRAND_LINE = 'Guardentra: where trust meets intelligence';

export const SUPPORT_EMAIL = 'support@guardentra.com';

export const SUPPORT_MAILTO = `mailto:${SUPPORT_EMAIL}`;

/**
 * Public status page (issue #367). Hosted by UptimeRobot, outside our own
 * infrastructure, so it stays reachable when the app is not. It reports two
 * outside checks of guardentra.com; it is not a service-level promise.
 */
export const STATUS_PAGE_URL = 'https://stats.uptimerobot.com/mt8DGvLABk';
