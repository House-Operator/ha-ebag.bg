/* Timings and thresholds of the panel. */

// A camera reads a barcode 30 or more times a second. After a code is accepted, nothing
// is read for READ_PAUSE_MS, and the same code is ignored for SAME_CODE_PAUSE_MS.
export const READ_PAUSE_MS = 1500;
export const SAME_CODE_PAUSE_MS = 3000;
export const FRAME_GAP_MS = 60;
export const HINT_AFTER_MS = 8000;
export const DARK_LEVEL = 55; // average brightness (0-255) below which the picture is "dark"
export const QUANTITY_DELAY_MS = 700; // wait for more taps on + and − before sending
export const SWIPE_MIN_PX = 90;
export const SWIPE_START_PX = 8; // how far a finger moves before it is a swipe or a scroll
export const IMAGE_LINK_SECONDS = 3600; // how long a signed picture link works
export const IMAGE_RETRY_MS = 30000; // wait this long before asking for a picture that failed again
export const RECHECK_MS = 15000; // how often to look again while an account is not available
export const PRICE_CACHE_MS = 30000; // how long the prices of a product are kept before they are read again
