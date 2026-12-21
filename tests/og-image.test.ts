// The Open Graph card (demo-account AC15), the MyTake wordmark alone, drawn at build: 1200x630 PNG with its alt;
// Fredoka read from Google Fonts while building; a font that can't be fetched or read is left out (the card falls back
// to next/og's own font) and the card still renders, so the build never fails on it.
import { readFileSync } from "node:fs";
import { ImageResponse } from "next/og";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: vi.fn(), cacheTag: vi.fn() }));
vi.mock("next/og", { spy: true });

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const urlOf = (input: Parameters<typeof fetch>[0]) => String(input instanceof Request ? input.url : input);

async function pngSize(response: Response) {
  const png = Buffer.from(await response.arrayBuffer());
  expect(png.subarray(1, 4).toString()).toBe("PNG");
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

test("the card is a 1200x630 PNG with alt text naming MyTake (AC15)", async () => {
  const card = await import("../app/opengraph-image");
  expect(card.size).toEqual({ width: 1200, height: 630 });
  expect(card.contentType).toBe("image/png");
  expect(card.alt).toMatch(/MyTake/);
});

test("Fredoka comes from Google Fonts as a font file the card can read", async () => {
  const font = readFileSync("node_modules/next/dist/compiled/@vercel/og/Geist-Regular.ttf");
  const css = "@font-face { font-family: 'Fredoka'; font-weight: 600; src: url(https://fonts.gstatic.com/s/fredoka/v1/f600.ttf) format('truetype'); }";
  fetchMock.mockImplementation(async (input) => {
    const url = urlOf(input);
    if (url.startsWith("https://fonts.googleapis.com/css2?family=Fredoka:wght@600")) return new Response(css);
    if (url === "https://fonts.gstatic.com/s/fredoka/v1/f600.ttf") return new Response(new Uint8Array(font));
    return new Response("", { status: 404 });
  });
  const { default: Image, loadCard } = await import("../app/opengraph-image");

  const card = await loadCard();

  expect(card.font).toBe(font.toString("base64"));
  vi.mocked(ImageResponse).mockClear();
  expect(await pngSize(await Image())).toEqual([1200, 630]);
  expect(ImageResponse).toHaveBeenCalledTimes(1);
  const fonts = vi.mocked(ImageResponse).mock.calls[0][1]?.fonts;
  expect(fonts?.map(({ name, weight, style }) => ({ name, weight, style })))
    .toEqual([{ name: "Fredoka", weight: 600, style: "normal" }]);
  expect(fonts?.[0].data).toEqual(font);
});

test("when the font can't be fetched, the card renders in next/og's own font", async () => {
  fetchMock.mockRejectedValue(new TypeError("fetch failed"));
  const { default: Image, loadCard } = await import("../app/opengraph-image");

  const card = await loadCard();
  expect(card.font).toBeNull();

  expect(await pngSize(await Image())).toEqual([1200, 630]);
});

test.each([
  ["without a font signature", new TextEncoder().encode("not a font")],
  ["with a truncated TTF", new Uint8Array([0, 1, 0, 0])],
])("an HTTP 200 font response %s still produces a complete PNG", async (kind, bytes) => {
  fetchMock.mockImplementation(async (input) => {
    const url = new URL(urlOf(input));
    if (url.hostname === "fonts.googleapis.com") {
      return new Response("@font-face { src: url(https://fonts.gstatic.com/f600.ttf) format('truetype'); }");
    }
    return url.hostname === "fonts.gstatic.com" ? new Response(bytes) : new Response(null, { status: 404 });
  });
  const { default: Image, loadCard } = await import("../app/opengraph-image");

  if (kind === "without a font signature") expect.soft((await loadCard()).font).toBeNull();
  expect(await pngSize(await Image())).toEqual([1200, 630]);
});

test.each(["https://fonts.gstatic.com.example.test/f600.ttf", "http://fonts.gstatic.com/f600.ttf"])(
  "the font URL %s is refused before fetching it",
  async (file) => {
    fetchMock.mockImplementation(async (input) => {
      if (new URL(urlOf(input)).hostname === "fonts.googleapis.com") {
        return new Response(`@font-face { src: url(${file}) format('truetype'); }`);
      }
      return new Response(null, { status: 404 });
    });
    const { loadCard } = await import("../app/opengraph-image");

    expect((await loadCard()).font).toBeNull();
    expect(fetchMock.mock.calls.map(([input]) => urlOf(input))).not.toContain(file);
  },
);

test("the font requests reject redirects", async () => {
  fetchMock.mockImplementation(async (input) => {
    if (new URL(urlOf(input)).hostname === "fonts.googleapis.com") {
      return new Response("@font-face { src: url(https://fonts.gstatic.com/f600.ttf) format('truetype'); }");
    }
    return Response.redirect("https://example.test/asset");
  });
  const { loadCard } = await import("../app/opengraph-image");

  const card = await loadCard();
  expect(card.font).toBeNull();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls.every(([, init]) => init?.redirect === "error")).toBe(true);
});
