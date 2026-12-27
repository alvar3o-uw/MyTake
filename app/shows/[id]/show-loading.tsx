"use client";

import { useLayoutEffect, useState } from "react";
import { carriedShow } from "../carried";
import { ShowSkeleton } from "./show-skeleton";

/** The page's loading state: with the entry's details when it was opened from the library's panel. It keeps the show it
 *  started with (Next can hold it hidden while another show opens), and drops one carried for another page. */
export function ShowLoading() {
  const [show, setShow] = useState(carriedShow);
  // The URL is the new page's only once it commits, so this waits for that; a layout effect, so nothing wrong is painted.
  useLayoutEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the committed URL, which no render can
    setShow((current) => (current && current.path !== window.location.pathname ? null : current));
  }, []);
  return <ShowSkeleton item={show?.item} />;
}
