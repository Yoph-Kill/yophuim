/* Where the window opens, and how much of a saved rectangle to trust.

   A window remembers its place so the next launch lands where the last one
   was left. The place it was left can be gone by then: the monitor it sat on
   is unplugged, the laptop is on a train, the screen resolution changed. A
   rectangle that no longer touches a display would open a window nobody can
   reach, so it is pulled back onto the nearest one. */

export const DEFAULT_SIZE = { width: 1280, height: 840 };
export const MIN_SIZE = { width: 560, height: 420 };

/* How much of the saved window must still land on a display for that display
   to be the one it belongs to. Smaller than a title bar is not enough. */
const ON_SCREEN = 96;

/* A display smaller than this is not a display: a headless session, or a shell
   asked before the screens are up, reports one pixel and would cut the window
   down to nothing. It is treated as "no screens known". */
const REAL_DISPLAY = { width: 320, height: 240 };

const number = value => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const clamp = (value, low, high) => Math.min(Math.max(value, low), high);

/** The displays' usable rectangles: the screen minus the taskbar or the Dock.
    Anything malformed is dropped rather than guessed at. */
function workAreas(displays) {
  return (Array.isArray(displays) ? displays : [])
    .map(display => (display && (display.workArea || display.bounds)) || null)
    .filter(area => area
      && number(area.width) >= REAL_DISPLAY.width
      && number(area.height) >= REAL_DISPLAY.height)
    .map(area => ({
      x: number(area.x) ?? 0,
      y: number(area.y) ?? 0,
      width: number(area.width),
      height: number(area.height),
    }));
}

function overlap(a, b) {
  const x = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const y = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return { x: Math.max(0, x), y: Math.max(0, y) };
}

/** The display a saved rectangle mostly sits on, if it still touches one. */
function homeFor(rect, areas) {
  let best = null;
  let bestArea = 0;
  for (const area of areas) {
    const shared = overlap(rect, area);
    if (shared.x < ON_SCREEN || shared.y < ON_SCREEN) continue;
    const size = shared.x * shared.y;
    if (size > bestArea) {
      best = area;
      bestArea = size;
    }
  }
  return best;
}

/**
 * The rectangle to open at.
 *
 * @param {object|null} saved     what the last run wrote: {x, y, width, height, maximised}
 * @param {Array} displays        Electron's screen.getAllDisplays()
 * @param {object} [fallback]     size to use when nothing was saved
 * @returns {{x: number, y: number, width: number, height: number, maximised: boolean}}
 */
export function placeWindow(saved, displays, fallback = DEFAULT_SIZE) {
  const areas = workAreas(displays);
  const primary = areas[0] || { x: 0, y: 0, width: fallback.width, height: fallback.height };
  const record = saved && typeof saved === 'object' ? saved : {};

  const wantWidth = Math.max(MIN_SIZE.width, number(record.width) ?? fallback.width);
  const wantHeight = Math.max(MIN_SIZE.height, number(record.height) ?? fallback.height);
  const savedX = number(record.x);
  const savedY = number(record.y);
  const maximised = record.maximised === true;

  /* No place to put it: the middle of the main screen, at the size asked for,
     cut down to fit if the screen is smaller than that. */
  if (savedX === null || savedY === null) {
    const width = Math.min(wantWidth, primary.width);
    const height = Math.min(wantHeight, primary.height);
    return {
      x: Math.round(primary.x + (primary.width - width) / 2),
      y: Math.round(primary.y + (primary.height - height) / 2),
      width,
      height,
      maximised,
    };
  }

  const rect = { x: savedX, y: savedY, width: wantWidth, height: wantHeight };
  const home = homeFor(rect, areas) || primary;
  const width = Math.min(wantWidth, home.width);
  const height = Math.min(wantHeight, home.height);
  return {
    x: Math.round(clamp(savedX, home.x, home.x + home.width - width)),
    y: Math.round(clamp(savedY, home.y, home.y + home.height - height)),
    width,
    height,
    maximised,
  };
}
