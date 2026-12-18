import { cacheLife } from "next/cache";
import { ImageResponse } from "next/og";

// The Open Graph card for / (demo-account AC15): the MyTake wordmark alone, centred on the app's background (the
// owner's call, Dec 17: "js make it the my take logo"). Drawn once, at build time: Fredoka comes from Google Fonts
// while building, inside a cache that never revalidates, so the build prerenders the PNG and a request only ever gets
// that file (nothing is fetched then). Without the font the card uses next/og's own; the build never fails on it.

export const alt = "MyTake.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const WORDMARK = ["My", "Take."];
// Only the glyphs the card draws, so the font file stays small.
const GLYPHS = [...new Set(WORDMARK.join(""))].join("");
const FONT_CSS = `https://fonts.googleapis.com/css2?family=Fredoka:wght@600&text=${encodeURIComponent(GLYPHS)}`;
const FETCH_TIMEOUT_MS = 10_000;

const colour = { bg: "#131313", text: "#f3efe9", accent: "#ff8a3d" }; // app/tokens.css: --mt-bg, --mt-text, --mt-accent
/** What the card needs from outside, as a string so the cache can hold it: the font (base64), or null if it couldn't
 *  be fetched. */
export type Card = { font: string | null };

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

/** Fetches the font; never throws. */
export async function loadCard(): Promise<Card> {
  return { font: await loadFont() };
}

async function buildTimeCard() {
  "use cache";
  cacheLife({ revalidate: Infinity, expire: Infinity }); // fetched while building, never again
  return loadCard();
}

function drawCard({ font }: Card) {
  // Satori refuses a style with an undefined value, so the font is spread in only when set.
  const face = font ? { fontFamily: "Fredoka" } : {};
  return new ImageResponse(
    (
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "center", width: "100%", height: "100%",
        background: colour.bg,
      }}>
        <div style={{
          display: "flex", ...face, fontWeight: 600, fontSize: 160, letterSpacing: "-0.02em", lineHeight: 1,
          color: colour.text,
        }}>
          {WORDMARK[0]}<span style={{ color: colour.accent }}>{WORDMARK[1]}</span>
        </div>
      </div>
    ),
    { ...size, ...(font && { fonts: [{ name: "Fredoka", data: Buffer.from(font, "base64"), weight: 600, style: "normal" }] }) },
  );
}

export default async function Image() {
  const card = await buildTimeCard();
  if (card.font) {
    try {
      const response = drawCard(card);
      // Rendering happens in the stream. Buffer it before returning so a font decode error can fall back.
      return new Response(await response.arrayBuffer(), { headers: response.headers });
    } catch {
      // Fall back to next/og's own font below.
    }
  }
  return drawCard({ font: null });
}
