import type { Metadata } from "next";
import { getAccount } from "@/lib/dal";
import { AccountScreen } from "./account-screen";

export const metadata: Metadata = {
  title: "Account · MyTake",
};

// Signed-in only: proxy.ts sends visitors without a session cookie to /sign-in, and the session check redirects
// there too. The page renders at once; only the email waits for the session (inside the screen's Suspense).
export default function AccountPage() {
  return <AccountScreen email={getAccount().then(({ email }) => email)} />;
}
