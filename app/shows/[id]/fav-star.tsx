import { Star } from "lucide-react";
import { useEffect, useRef } from "react";
import { popStar } from "@/app/library/pop";

/** The star in "Favourite Episode" and a season's head. It pops when it turns into the favourite, never on load. */
export function FavStar({ on }: { on: boolean }) {
  const ref = useRef<SVGSVGElement>(null);
  const was = useRef(on);
  useEffect(() => {
    if (on && !was.current) popStar(ref.current);
    was.current = on;
  }, [on]);
  return <Star ref={ref} aria-hidden="true" className="show-fav-star" />;
}
