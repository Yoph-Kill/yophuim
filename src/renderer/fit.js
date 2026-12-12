/* How many bookmarks fit on the bar. The chrome is a plain page loaded from
   file://, where module scripts are blocked, so this stays a classic script
   with one global; test/fit.test.mjs runs it in a vm.

   Widths are measured pixels, `available` is the bar's inner width, and the
   menu button has a width of its own, so it is only counted once something is
   actually hidden. */
function fitBookmarks(widths, available, options) {
  const moreWidth = (options && options.moreWidth) || 30;
  const gap = (options && options.gap) || 2;
  const list = (widths || []).filter(width => Number(width) >= 0).map(Number);
  const total = list.reduce((sum, width) => sum + width + gap, 0);
  if (total <= available) return { count: list.length, overflow: 0 };
  let count = list.length;
  let used = total;
  while (count > 0) {
    count -= 1;
    used -= list[count] + gap;
    if (used + moreWidth + gap <= available) break;
  }
  return { count, overflow: list.length - count };
}
