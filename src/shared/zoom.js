/* Page zoom as a number, kept the way Electron keeps it: a zoom *level*, where
   0 is 100% and every level multiplies the page by 1.2. Chromium's own range is
   25% to 500% (levels -6 to 8), and one notch of the wheel moves half a level,
   which is the ~10% a browser gives per notch. */

export const ZOOM_STEP = 0.5;
export const ZOOM_MIN = -6;
export const ZOOM_MAX = 8;

const snap = level => Math.round(Number(level) * 2) / 2;

/** One notch up, down, or back to 100%. Anything else leaves the level alone. */
export function stepZoom(level, direction) {
  const current = snap(Number(level) || 0);
  if (direction === 'reset') return 0;
  const delta = direction === 'in' ? ZOOM_STEP : direction === 'out' ? -ZOOM_STEP : 0;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, snap(current + delta)));
}

export function zoomPercent(level) {
  return Math.round(Math.pow(1.2, Number(level) || 0) * 100);
}

export function isZoomed(level) {
  return Math.abs(Number(level) || 0) > 0.001;
}
