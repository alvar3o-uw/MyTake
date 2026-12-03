import type { Metadata } from "next";
import { SiteFooter, SiteHeader, SitePage } from "@/app/_site/chrome";

export const metadata: Metadata = {
  title: "About · MyTake",
};

// TMDB's attribution (AC10; TMDB API Terms of Use §3): its logo, smaller and quieter than MyTake's wordmark, and its
// notice word for word.
export default function AboutPage() {
  return (
    <SitePage>
      <SiteHeader />
      <main className="about">
        <h1 className="about-title">About MyTake</h1>
        <p className="about-lede">
          MyTake is one place to log films, TV and anime, each with a 0.0–10.0 rating and a short take of your own.
        </p>
        <section className="about-tmdb" aria-label="TMDB">
          <p>Titles, posters and stills come from TMDB.</p>
          <a className="about-logo" href="https://www.themoviedb.org">
            {/* TMDB's own SVG, served as is. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/tmdb-logo.svg" alt="TMDB" width={273} height={36} />
          </a>
          <p className="about-notice">
            This application uses TMDB and the TMDB APIs but is not endorsed, certified, or otherwise approved by TMDB.
          </p>
        </section>
      </main>
      <SiteFooter />
    </SitePage>
  );
}
