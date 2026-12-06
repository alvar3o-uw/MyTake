"use client";

// For the pages an email's link opens with its token in the fragment (set a new password, confirm your email).

/** The link's token, taken out of the address bar and the history entry at once (keeping Next's own history state),
 *  so the fragment never reaches the server or its logs. An empty token counts as none. */
export function takeToken() {
  const { hash, pathname, search } = window.location;
  if (hash) window.history.replaceState(window.history.state, "", pathname + search);
  return new URLSearchParams(hash.slice(1)).get("token") || null;
}

/** A broken link's heading takes focus as it appears, once, whether the link had no token or a reply said it's
 *  used or expired. A stable function, so React calls it only when the heading mounts. */
export function focusOnArrival(heading: HTMLElement | null) {
  heading?.focus();
}
