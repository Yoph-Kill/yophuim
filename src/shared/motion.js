/* Should this window move?

   The website's Settings page has a Reduce motion switch, and it is the one
   people actually use: it already calms the site, and the browser is part of
   the same account. The site leaves its choice in a cookie on its own origin
   (the way it leaves the session token), so the browser can read it without a
   second settings store to keep in step.

   The desktop's own setting counts too, and so does a browser that cannot ask.
   Reduction is only ever added, never taken away: a person who asked the
   desktop for less motion does not get it back because a web page defaulted to
   "full". */

export const MOTION_COOKIE = 'yoph.motion';

/**
 * @param {{site?: string, os?: boolean}} sources
 *   site — the value of the site's motion preference, if one was ever chosen
 *   os   — the desktop's prefers-reduced-motion
 * @returns {'reduced'|'full'}
 */
export function motionOf({ site, os } = {}) {
  if (String(site || '') === 'reduced') return 'reduced';
  if (os === true) return 'reduced';
  return 'full';
}

export const reduced = motion => motion === 'reduced';
