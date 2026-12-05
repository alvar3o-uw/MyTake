"use client";

import { LogOut } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { signOut } from "@/lib/auth-client";
import { useDelayedFlag } from "./hooks";

/** Sign out through Better Auth's client: busy with its label kept, then the start page (or `to`). A failure says so
 *  under the button until the next try. */
export function SignOutButton({ className, to = "/" }: { className?: string; to?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const showSpinner = useDelayedFlag(busy);

  async function leave() {
    setFailed(false);
    setBusy(true);
    try {
      const { error } = await signOut();
      if (error) throw error;
      router.replace(to);
    } catch {
      setBusy(false);
      setFailed(true);
    }
  }

  return (
    <div className={className}>
      <Button variant="outline" size="sm" onClick={leave} disabled={busy} aria-busy={busy || undefined}>
        {showSpinner
          ? <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />
          : <LogOut aria-hidden="true" />}
        Sign out
      </Button>
      {failed && <p role="alert" className="lib-signout-error">Couldn&apos;t sign out. Try again.</p>}
    </div>
  );
}
