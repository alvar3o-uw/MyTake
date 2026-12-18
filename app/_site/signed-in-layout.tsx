import type { ReactNode } from "react";
import { getDemoStatus } from "@/lib/dal";
import { DemoStatusProvider } from "./demo";

/** The signed-in pages' layout (library, Account, a show): hands the top bar the demo banner's status, read per
 *  request and streamed (the banner waits for it behind its own Suspense; a real account's resolves to null). */
export function SignedInLayout({ children }: { children: ReactNode }) {
  return <DemoStatusProvider status={getDemoStatus()}>{children}</DemoStatusProvider>;
}
