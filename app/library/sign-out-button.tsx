"use client";

import { LogOut } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { signOut } from "@/lib/auth-client";
import { useDelayedFlag } from "./hooks";

/** Sign out through Better Auth's client: busy with its label kept, then a full load of the start page (or `to`).
 *  A failure says so under the button until the next try. */
export function SignOutButton({ className, to = "/" }: { className?: string; to?: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const showSpinner = useDelayedFlag(busy);

  async function leave() {
    setFailed(false);
    setBusy(true);
    try {
      const { error } = await signOut();
      if (error) throw error;
      // A full page load, not the client router: the router can keep the signed-in page and leave Sign Out busy.
      window.location.replace(to);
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
        Sign Out
      </Button>
      {failed && <p role="alert" className="lib-signout-error">Couldn&apos;t sign out. Try again.</p>}
    </div>
  );
}
