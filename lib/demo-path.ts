export const demoEndpoint = "/demo";
export const demoPath = `/api/auth${demoEndpoint}`;
export const demoMethod = "POST";

/** The demo's switch (off unless exactly "true"), read where it's used so a server reads it at run time. */
export function isDemoEnabled() {
  return process.env.DEMO_ENABLED === "true";
}
