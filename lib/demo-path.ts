export const demoEndpoint = "/demo";
export const demoPath = `/api/auth${demoEndpoint}`;
export const demoMethod = "POST";

/** The demo's switch (off unless exactly "true"), read where it's used so a server reads it at run time. */
export function isDemoEnabled() {
  return process.env.DEMO_ENABLED === "true";
}

/** Adds a demo may make in all (deleting one doesn't give it back): enforced by the DAL, shown by the banner and terms. */
export const DEMO_ADD_LIMIT = 30;

/** What the screens call a demo account instead of its made-up address. */
export const DEMO_ACCOUNT_LABEL = "Demo account";

export function isDemoEmail(email: string) {
  return email.trim().toLowerCase().endsWith("@demo.invalid");
}
