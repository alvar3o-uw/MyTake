type Reason = "success" | "job threw" | "all titles failed" | "deadline reached"
  | "missing credentials" | "sign-in failed" | "sign-out failed"
  | "not tested: sign-in failed" | "save failed" | "email failed";

export async function report(slug: string, reason: Reason = "success") {
  const key = process.env.HEALTHCHECKS_PING_KEY;
  if (!key) return;

  const suffix = reason === "success" ? "" : "/fail";
  const url = `https://hc-ping.com/${key}/${slug}${suffix}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const response = await fetch(url, {
        method: "POST",
        body: reason,
        signal: AbortSignal.timeout(5000),
        redirect: "error",
      });
      if (response.status === 200) return;
    } catch {
      // Fetch errors can include the secret URL.
    }
  }
  console.error(`Could not deliver Healthchecks report for ${slug}`);
}
