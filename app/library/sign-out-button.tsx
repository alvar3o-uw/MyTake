"use client";

import { LogOut } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { signOut } from "@/lib/auth-client";
import { useDelayedFlag } from "./hooks";

/** Sign out through Better Auth's client: busy with its label kept, then the start page. */
export function SignOutButton({ className }: { className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const showSpinner = useDelayedFlag(busy);

  async function leave() {
    setBusy(true);
    try {
      const { error } = await signOut();
      if (error) throw error;
      router.replace("/");
    } catch {
      setBusy(false);
    }
  }

  return (
    <Button variant="outline" size="sm" className={className} onClick={leave} disabled={busy} aria-busy={busy || undefined}>
      {showSpinner
        ? <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />
        : <LogOut aria-hidden="true" />}
      Sign out
    </Button>
  );
}
