import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { ArrowRight, LockKeyhole, Terminal } from "lucide-react";
import type { Session } from "@wox/contracts";
import { Button } from "@wox/ui";
import { api, json } from "../lib/api";

export function UnlockScreen({ setupRequired, onUnlocked }: { setupRequired: boolean; onUnlocked(session: Session): void }) {
  const [pin, setPin] = useState("");
  const mutation = useMutation({
    mutationFn: () => api<Session>("/api/auth/unlock", { method: "POST", body: json({ pin }) }),
    onSuccess: onUnlocked,
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!setupRequired) mutation.mutate();
  };

  return (
    <main className="unlock-shell">
      <section className="unlock-card" aria-labelledby="unlock-title">
        <div className="brand-mark" aria-hidden="true">
          w<span>·</span>
        </div>
        <p className="eyebrow">write-only x</p>
        <h1 id="unlock-title">A quieter door into X.</h1>
        <p className="lede">
          Write, open a specific post, and answer the people who reached out. There is no timeline behind this door.
        </p>
        {setupRequired ? (
          <div className="setup-notice">
            <Terminal aria-hidden="true" />
            <div>
              <strong>First-run setup is required</strong>
              <p>
                On the server, run <code>wox setup-pin</code> (or <code>pnpm setup-pin</code> from a source checkout), then return here to unlock.
              </p>
            </div>
          </div>
        ) : (
          <form className="unlock-form" onSubmit={submit}>
            <label htmlFor="pin">PIN or passphrase</label>
            <div className="unlock-input-row">
              <LockKeyhole aria-hidden="true" />
              <input
                id="pin"
                type="password"
                autoComplete="current-password"
                autoFocus
                value={pin}
                minLength={6}
                maxLength={128}
                onChange={(event) => setPin(event.target.value)}
                placeholder="Enter your PIN"
              />
              <Button type="submit" aria-label="Unlock" disabled={pin.length < 6 || mutation.isPending}>
                <ArrowRight aria-hidden="true" />
              </Button>
            </div>
            {mutation.error ? <p className="form-error" role="alert">{mutation.error.message}</p> : null}
          </form>
        )}
        <p className="unlock-footnote">Your PIN and X credentials stay on this server.</p>
      </section>
    </main>
  );
}
