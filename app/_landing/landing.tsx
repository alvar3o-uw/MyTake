import { Plus } from "lucide-react";
import Link from "next/link";
import { Suspense, use, type ReactNode } from "react";
import { Notice, SiteFooter, SiteHeader, SitePage } from "@/app/_site/chrome";
import { DemoGroup, DemoTry } from "@/app/_site/demo";
import { EntryBody, phoneGridSizes, Poster, ResultContent, statuses, tmdbSrcSet, UNAVAILABLE } from "@/app/library/badges";
import type { LibraryItem } from "@/app/library/types";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { RevealRow, RevealStage, RevealWall } from "./reveal";
import "@/app/library/library.css";
import "./landing.css";

type Sample = Promise<LibraryItem[]>;
type Search = Promise<{ account?: string | string[] }>;
type TitleRef = readonly [LibraryItem["mediaType"], number];

// Where each sample title goes (the landing contract), by TMDB type and id from fixtures/sample-library.json.
const MAD_MAX: TitleRef = ["movie", 76341];
const SPIRITED_AWAY: TitleRef = ["movie", 129];
const ARCANE: TitleRef = ["tv", 94605];
const FRIEREN: TitleRef = ["tv", 209867];
const SHOGUN: TitleRef = ["tv", 126308];
const MUSHI_SHI: TitleRef = ["tv", 26867];
const ATTACK_ON_TITAN: TitleRef = ["tv", 1429];
const PERFECT_DAYS: TitleRef = ["movie", 976893];
const PAST_LIVES: TitleRef = ["movie", 666277];
const SEVERANCE: TitleRef = ["tv", 95396];

function finder(items: LibraryItem[]) {
  return ([mediaType, tmdbId]: TitleRef) =>
    items.find((item) => item.mediaType === mediaType && item.tmdbId === tmdbId);
}

/** Put on <html> before the page paints (app/page.tsx): the landing's soft-rise start states apply only with
 *  JavaScript on and reduced motion off; the headline, line and buttons rise two frames later, never waiting on
 *  TMDB; if the page's scripts never start, everything shows after 4 s. */
export const MOTION_SCRIPT = `(function(){var r=document.documentElement;
if(!window.matchMedia||matchMedia("(prefers-reduced-motion: reduce)").matches)return;
r.classList.add("mt-motion");
window.mtMotionFallback=setTimeout(function(){r.classList.remove("mt-motion")},4000);
requestAnimationFrame(function(){requestAnimationFrame(function(){r.classList.add("mt-hero-in")})})})();`;

// ---------- Read-only sample pieces: the library's own parts, never live controls ----------

/** How wide the stills are shown. On phones the widths are set so that each picks about a 2x picture, 3x phones too. */
const phoneStill = "(max-width: 767px) and (min-resolution: 2.5dppx) 62vw, (max-width: 767px) 92vw";
const mainShot = `${phoneStill}, (max-width: 1099px) 62vw, 672px`;
const sideShot = "(max-width: 767px) and (min-resolution: 2.5dppx) 23vw, (max-width: 767px) 34vw, 288px";
const pieceStill = `${phoneStill}, (max-width: 1023px) 84vw, 560px`;

/** A TMDB still, or a blank tile of the same shape when TMDB has none or is down. */
function Still({ item, className, sizes, first = false, lazy = false }: {
  item?: LibraryItem;
  className: string;
  sizes: string;
  /** Downloaded ahead of the page's other pictures. */
  first?: boolean;
  lazy?: boolean;
}) {
  const url = item?.title?.stillUrl;
  if (!url) return <span className={className} aria-hidden="true" />;
  // Plain images from TMDB's image server, as the library's posters (no stored copies).
  // eslint-disable-next-line @next/next/no-img-element
  return <img className={className} loading={lazy ? "lazy" : undefined} fetchPriority={first ? "high" : undefined} sizes={sizes} srcSet={tmdbSrcSet(url, [300, 780, 1280])} src={url} alt="" width={1280} height={720} decoding="async" />;
}

const posterSizes = {
  card: "(max-width: 767px) 80px, 132px",
  compact: "80px",
  wall: `${phoneGridSizes}, (max-width: 1099px) 24vw, 184px`,
};

/** A sample entry drawn as the library draws it, tagged "Sample": a card ("card", compact below 768px), the compact
 *  card ("compact"), or a wall entry ("wall") at every width. */
function SampleEntry({ item, layout, lazy = true, className }: {
  item: LibraryItem;
  layout: "card" | "compact" | "wall";
  lazy?: boolean;
  className?: string;
}) {
  return (
    <article
      className={cn("lib-entry", layout === "wall" ? null : "land-card", layout === "compact" && "land-compact", className)}
      data-layout={layout === "wall" ? "wall" : undefined}
    >
      <span className="land-poster">
        <Poster url={item.title?.posterUrl} sizes={posterSizes[layout]} name={item.title?.name} loading={lazy ? "lazy" : undefined} />
        <span className="land-tag">Sample</span>
      </span>
      <EntryBody item={item} />
    </article>
  );
}

const statusLabel = (item: LibraryItem) => statuses.find(({ value }) => value === item.status)?.label;
const describe = (item: LibraryItem) => {
  const title = item.title;
  const name = title ? [title.name, title.year, title.medium].filter(Boolean).join(", ") : UNAVAILABLE;
  return `${name}, in library, ${statusLabel(item)}.`;
};

function Stage({ sample }: { sample: Sample }) {
  const find = finder(use(sample));
  const card = find(MAD_MAX);
  return (
    <RevealStage className="land-stage-inner land-stage-live">
      <Still className="land-shot land-shot-main" sizes={mainShot} item={card} first />
      <Still className="land-shot land-shot-left" sizes={sideShot} item={find(SPIRITED_AWAY)} />
      {/* Hidden below 1100px, where a lazy picture is never downloaded. */}
      <Still className="land-shot land-shot-top" sizes={sideShot} item={find(ARCANE)} lazy />
      <Still className="land-shot land-shot-bottom" sizes={sideShot} item={find(FRIEREN)} />
      {card && (
        <div className="land-hero-card">
          <SampleEntry item={card} layout="card" lazy={false} className="land-lift" />
        </div>
      )}
    </RevealStage>
  );
}

function SearchPiece({ sample }: { sample: Sample }) {
  const find = finder(use(sample));
  const results = [find(SHOGUN), find(MUSHI_SHI)].filter((item) => item !== undefined);
  return (
    <>
      <Still className="land-piece-still" sizes={pieceStill} item={find(SHOGUN)} lazy />
      <span className="land-tag land-piece-tag">Sample</span>
      <div className="land-piece-ui" role="img" aria-label={`Sample search for “sh”: ${results.map(describe).join(" ")}`}>
        <div className="lib-add land-add land-lift">
          <span className="lib-add-label">
            <span className="lib-plus"><Plus size={14} strokeWidth={2.75} aria-hidden="true" /></span>
            Add
          </span>
          <span className="land-add-text">sh<span className="land-caret" /></span>
          <span className="lib-add-end"><kbd className="lib-hint">/</kbd></span>
        </div>
        <div className="land-results land-lift">
          {results.map((item) => (
            <div key={item.id} className="lib-result">
              <ResultContent title={item.title} logged status={item.status} />
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

function StatusPiece({ sample }: { sample: Sample }) {
  const find = finder(use(sample));
  const trio = [find(ATTACK_ON_TITAN), find(FRIEREN), find(PERFECT_DAYS)].filter((item) => item !== undefined);
  return (
    <>
      <Still className="land-piece-still" sizes={pieceStill} item={find(PERFECT_DAYS)} lazy />
      <div className="land-piece-ui land-wide">
        <ol className="land-panel land-trio land-lift" aria-label="Sample entries, one in each status">
          {trio.map((item) => <li key={item.id}><SampleEntry item={item} layout="wall" /></li>)}
        </ol>
      </div>
    </>
  );
}

function CardPiece({ sample, title, compact = false }: { sample: Sample; title: TitleRef; compact?: boolean }) {
  const item = finder(use(sample))(title);
  return (
    <>
      <Still className="land-piece-still" sizes={pieceStill} item={item} lazy />
      <div className="land-piece-ui">
        {item && <SampleEntry item={item} layout={compact ? "compact" : "card"} className="land-lift" />}
      </div>
    </>
  );
}

function Wall({ sample }: { sample: Sample }) {
  const items = use(sample);
  return (
    <RevealWall className="land-wall" aria-label="Sample library, read-only">
      {items.map((item) => <li key={item.id}><SampleEntry item={item} layout="wall" /></li>)}
    </RevealWall>
  );
}

// ---------- Blank tiles of the same shapes while the sample streams in ----------

function StageTiles() {
  return (
    <div className="land-stage-inner" aria-busy="true">
      <span className="sr-only">Loading a sample entry</span>
      <span className="land-shot land-shot-main" aria-hidden="true" />
      <span className="land-shot land-shot-left" aria-hidden="true" />
      <span className="land-shot land-shot-top" aria-hidden="true" />
      <span className="land-shot land-shot-bottom" aria-hidden="true" />
      <div className="land-hero-card" aria-hidden="true"><span className="land-tile land-tile-card" /></div>
    </div>
  );
}

function PieceTiles() {
  return (
    <>
      <span className="land-piece-still" aria-hidden="true" />
      <span className="land-piece-ui land-tile land-tile-ui" aria-hidden="true" />
    </>
  );
}

function WallTiles() {
  return (
    <div aria-busy="true">
      <span className="sr-only">Loading the sample library</span>
      <ul className="land-wall" aria-hidden="true">
        {Array.from({ length: 12 }, (_, index) => (
          <li key={index}>
            <span className="land-tile land-tile-poster" />
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------- The page ----------

function Feature({ heading, text, flip = false, children }: {
  heading: string;
  text: string;
  flip?: boolean;
  children: ReactNode;
}) {
  return (
    <RevealRow className="land-feature">
      <div className="land-copy">
        <h2 className="land-row-head">{heading}</h2>
        <p>{text}</p>
      </div>
      <figure className={cn("land-piece", flip && "land-flip")}>
        <Suspense fallback={<PieceTiles />}>{children}</Suspense>
      </figure>
    </RevealRow>
  );
}

function SignUpCall() {
  return (
    <div className="land-cta">
      <Link className={cn(buttonVariants(), "land-signup")} href="/sign-up">Sign Up</Link>
      <p className="site-switch">Have an account? <Link className="site-link" href="/sign-in">Sign In</Link></p>
    </div>
  );
}

/** After an account is deleted (/?account=deleted, F3 AC12): above the hero copy, outside its load effect. */
function DeletedNotice({ searchParams }: { searchParams: Search }) {
  const { account } = use(searchParams);
  return account === "deleted" ? <Notice className="land-notice">Your account was deleted.</Notice> : null;
}

/** The landing (/, signed out): the hero copy and Sign up render at once; the stage, the feature pieces and the
 *  wall stream in from `sample` (TMDB titles), each behind its own Suspense (AC1). Try the Demo and its terms sit
 *  under both Sign Up rows once `demo` (the server's switch) says it's on (demo-account AC17, AC18). */
export function Landing({ sample, demo, searchParams }: { sample: Sample; demo?: Promise<boolean>; searchParams?: Search }) {
  return (
    <SitePage className="land">
      <SiteHeader />
      {/* The two Try the Demo buttons share one pending start. */}
      <DemoGroup>
        <main>
          <section className="land-hero" aria-labelledby="hero-head">
            <div className="site-wrap">
              {searchParams && (
                <Suspense fallback={null}>
                  <DeletedNotice searchParams={searchParams} />
                </Suspense>
              )}
              <div className="land-hero-copy">
                <h1 id="hero-head">Your take on what you watch.</h1>
                <p className="land-lede">
                  One place to log films, TV and anime, each with a 0.0–10.0 rating and a short take of your own.
                </p>
                <SignUpCall />
                <DemoTry enabled={demo} />
              </div>
              <figure className="land-stage" aria-label="A sample entry over stills from the sample library">
                <Suspense fallback={<StageTiles />}>
                  <Stage sample={sample} />
                </Suspense>
              </figure>
            </div>
          </section>

          <section className="site-wrap" aria-label="What MyTake does">
            <div className="land-features">
              <Feature
                heading="Search"
                text="One search for films, TV and anime. Titles you've already logged say so, with their status."
                flip
              >
                <SearchPiece sample={sample} />
              </Feature>
              <Feature heading="Status" text="Every title sits in one of three steps: Watchlist, Watching or Watched.">
                <StatusPiece sample={sample} />
              </Feature>
              <Feature
                heading="Rating"
                text="Type a score from 0.0 to 10.0, with one decimal. It sits in the orange ring on every entry."
                flip
              >
                <CardPiece sample={sample} title={PAST_LIVES} />
              </Feature>
              <Feature
                heading="Take"
                text="Say what you thought, in up to 500 characters. It sits in the teal bubble on the entry's card."
              >
                <CardPiece sample={sample} title={SEVERANCE} compact />
              </Feature>
            </div>
          </section>

          <section className="site-wrap" aria-labelledby="sample-head">
            <div className="land-sample">
              <div className="land-head">
                <h2 id="sample-head" className="lib-h1">Library</h2>
                <p className="lib-count">Sample entries · A–Z</p>
              </div>
              <p className="land-note">The real library, filled with sample entries. They&apos;re read-only; yours starts empty.</p>
              <Suspense fallback={<WallTiles />}>
                <Wall sample={sample} />
              </Suspense>
            </div>
          </section>

          <section className="site-wrap" aria-labelledby="closing-head">
            <div className="land-closing">
              <h2 id="closing-head">Start your own library.</h2>
              <SignUpCall />
              <DemoTry enabled={demo} />
            </div>
          </section>
        </main>
      </DemoGroup>
      <SiteFooter />
    </SitePage>
  );
}
