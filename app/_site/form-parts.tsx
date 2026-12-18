"use client";

import type { ComponentProps, ReactNode } from "react";
import { useDelayedFlag } from "@/app/library/hooks";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";

// The forms' shared parts (sign-up, sign-in, forgot password, set a new password, delete account).

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const NOT_AN_EMAIL = "Enter an email like name@example.com";
export const emailProblem = (email: string) => EMAIL.test(email.trim()) ? undefined : NOT_AN_EMAIL;
export const TOO_MANY = "Too many attempts. Wait a few seconds and try again.";
export const MIN_PASSWORD = 8; // Better Auth's minimum (F1 AC2)

type FieldProps = Omit<ComponentProps<typeof Input>, "id" | "aria-invalid" | "aria-describedby"> & {
  id: string;
  label: string;
  hint?: string | null;
  error?: string;
  /** Beside the label, on its row ("Forgot password?"). */
  aside?: ReactNode;
};

/** A labelled text field. Its hint sits under it, replaced by its error while it has one, and the field describes
 *  whichever shows; the error is announced. */
export function Field({ id, label, hint, error, aside, ...input }: FieldProps) {
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;
  const showHint = Boolean(hint) && !error;
  const labelled = <Label htmlFor={id} className="auth-label">{label}</Label>;
  return (
    <div className="auth-field">
      {aside ? <div className="auth-label-row">{labelled}{aside}</div> : labelled}
      <Input
        id={id}
        {...input}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? errorId : showHint ? hintId : undefined}
      />
      {showHint && <p id={hintId} className="auth-hint">{hint}</p>}
      {error && <p id={errorId} role="alert" className="auth-field-error">{error}</p>}
    </div>
  );
}

/** A form's full-width submit: enabled until the request starts, then busy with its label kept, the spinner after
 *  200 ms. `locked`: off while something else on the page runs (Try the Demo beside sign-in). */
export function Submit({ busy, locked = false, variant = "default", children }: {
  busy: boolean;
  locked?: boolean;
  variant?: "default" | "destructive";
  children: ReactNode;
}) {
  const showSpinner = useDelayedFlag(busy);
  return (
    <Button type="submit" variant={variant} className="auth-submit" disabled={busy || locked} aria-busy={busy || undefined}>
      {showSpinner && <Spinner aria-hidden="true" role="presentation" aria-label={undefined} />}
      {children}
    </Button>
  );
}
