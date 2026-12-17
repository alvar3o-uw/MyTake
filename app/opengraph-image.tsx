import { cacheLife } from "next/cache";
import { ImageResponse } from "next/og";
import { stillUrl } from "../lib/tmdb"; // relative: the node tests resolve no "@/" paths

// The Open Graph card for / (demo-account AC15), the approved `og-image.html`: the wordmark, the headline in Fredoka
// and three tilted stills from the landing's sample (Spirited Away, Mad Max, Frieren). Drawn once, at build time:
// Fredoka comes from Google Fonts and the stills from TMDB's image CDN while building, inside a cache that never
// revalidates, so the build prerenders the PNG and a request only ever gets that file (nothing is fetched then). A
// still that can't be fetched is left out; without the font the card uses next/og's own; the build never fails on
// either. No TMDB image is kept in git, only the stills' paths.

export const alt = "MyTake. Your take on what you watch, over stills from the sample library.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const HEADLINE = ["Your take on", "what you watch."];
const WORDMARK = ["My", "Take."];
// Only the glyphs the card draws, so the font file stays small.
const GLYPHS = [...new Set([...HEADLINE, ...WORDMARK].join(""))].join("");
const FONT_CSS = `https://fonts.googleapis.com/css2?family=Fredoka:wght@600&text=${encodeURIComponent(GLYPHS)}`;
// The landing's stage stills (app/_landing/landing.tsx): TMDB backdrop paths of Spirited Away (129), Mad Max: Fury
// Road (76341) and Frieren (209867), as the titles cache holds them.
const STILLS = {
  left: "/mSDsSDwaP3E7dEfUPWy4J0djt4O.jpg",
  main: "/uT895WNwm0aIJRtGizcQhrejWUo.jpg",
  right: "/rBOnrVlck7BIlGeWVlzYiZeg4l2.jpg",
} as const;
const FETCH_TIMEOUT_MS = 10_000;

const colour = { bg: "#131313", text: "#f3efe9", accent: "#ff8a3d" }; // app/tokens.css: --mt-bg, --mt-text, --mt-accent
type Still = keyof typeof STILLS;
/** What the card needs from outside, as strings so the cache can hold it: the font (base64) and the stills (data
 *  URIs); null for whatever couldn't be fetched. */
export type Card = { font: string | null; stills: Record<Still, string | null> };

async function get(url: string, host: string) {
  if (new URL(url).origin !== `https://${host}`) throw new Error(`Unexpected asset origin for ${host}`);
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${response.status} for ${url}`);
  return response;
}

async function loadFont() {
  try {
    const css = await (await get(FONT_CSS, "fonts.googleapis.com")).text();
    const file = /src:\s*url\(([^)]+)\)\s*format\(['"](?:truetype|opentype|woff)['"]\)/.exec(css)?.[1];
    if (!file) return null;
    const font = Buffer.from(await (await get(file, "fonts.gstatic.com")).arrayBuffer());
    const signature = font.toString("latin1", 0, 4);
    return ["\0\x01\0\0", "OTTO", "wOFF"].includes(signature) ? font.toString("base64") : null;
  } catch {
    return null;
  }
}

async function loadStill(path: string) {
  try {
    const url = stillUrl(path);
    if (!url) return null;
    const response = await get(url, "image.tmdb.org");
    const type = response.headers.get("content-type")?.split(";")[0] || "image/jpeg";
    if (type !== "image/jpeg" && type !== "image/png") return null;
    return `data:${type};base64,${Buffer.from(await response.arrayBuffer()).toString("base64")}`;
  } catch {
    return null;
  }
}

/** Fetches the font and the stills; never throws. */
export async function loadCard(): Promise<Card> {
  const [font, left, main, right] = await Promise.all([
    loadFont(), loadStill(STILLS.left), loadStill(STILLS.main), loadStill(STILLS.right),
  ]);
  return { font, stills: { left, main, right } };
}

async function buildTimeCard() {
  "use cache";
  cacheLife({ revalidate: Infinity, expire: Infinity }); // fetched while building, never again
  return loadCard();
}

const shadow = "0 40px 70px -36px rgba(0, 0, 0, 0.95)";
// Placed as og-image.html places them (16:9 stills), back to front: left, main, right.
const placed: Record<Still, { left: number; top: number; width: number; radius: number; rotate: number }> = {
  left: { left: 116, top: 432, width: 260, radius: 22, rotate: -6 },
  main: { left: 330, top: 404, width: 540, radius: 28, rotate: 0 },
  right: { left: 846, top: 470, width: 260, radius: 22, rotate: -3 },
};

function drawCard({ font, stills }: Card) {
  // Satori refuses a style with an undefined value, so the font and the tilt are spread in only when set.
  const face = font ? { fontFamily: "Fredoka" } : {};
  return new ImageResponse(
    (
      <div style={{ position: "relative", display: "flex", width: "100%", height: "100%", background: colour.bg }}>
        <div style={{
          position: "absolute", left: 64, top: 52, display: "flex", ...face, fontWeight: 600, fontSize: 34,
          letterSpacing: "-0.01em", lineHeight: 1, color: colour.text,
        }}>
          {WORDMARK[0]}<span style={{ color: colour.accent }}>{WORDMARK[1]}</span>
        </div>
        <div style={{
          position: "absolute", left: 0, right: 0, top: 128, display: "flex", flexDirection: "column",
          alignItems: "center", ...face, fontWeight: 600, fontSize: 104, lineHeight: 0.98,
          letterSpacing: "-0.025em", color: colour.text,
        }}>
          {HEADLINE.map((line) => <div key={line}>{line}</div>)}
        </div>
        {(Object.keys(placed) as Still[]).map((still) => {
          const src = stills[still];
          if (!src) return null;
          const { left, top, width, radius, rotate } = placed[still];
          return (
            // A data URI drawn into the PNG: next/og's own image element.
            // eslint-disable-next-line jsx-a11y/alt-text
            <img key={still} src={src} width={width} height={Math.round((width * 9) / 16)} style={{
              position: "absolute", left, top, borderRadius: radius, objectFit: "cover", boxShadow: shadow,
              ...(rotate && { transform: `rotate(${rotate}deg)` }),
            }} />
          );
        })}
      </div>
    ),
    { ...size, ...(font && { fonts: [{ name: "Fredoka", data: Buffer.from(font, "base64"), weight: 600, style: "normal" }] }) },
  );
}

export default async function Image() {
  const card = await buildTimeCard();
  for (const font of card.font ? [card.font, null] : [null]) {
    try {
      const response = drawCard({ ...card, font });
      // Rendering happens in the stream. Buffer it before returning so decode errors can fall back.
      return new Response(await response.arrayBuffer(), { headers: response.headers });
    } catch {
      // Retry with next/og's font, then omit stills if the render still fails.
    }
  }
  return drawCard({ font: null, stills: { left: null, main: null, right: null } });
}
