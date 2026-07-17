import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  ChevronRight,
  CircleUserRound,
  Database,
  Download,
  KeyRound,
  Lock,
  LogOut,
  Moon,
  RefreshCw,
  Sun,
  Unplug,
} from "lucide-react";
import type { Session, Settings, SyncStatus, Theme, Usage } from "@wox/contracts";
import { Button } from "@wox/ui";
import { api, json } from "../lib/api";
import { useToast } from "../components/Toast";

interface Diagnostics {
  version: string;
  nodeEnv: string;
  xMode: string;
  oauthConfigured: boolean;
  xAccessLevel: string;
  connected: boolean;
  connectionState: string;
  mediaUploadAuthorized: boolean;
  sync: SyncStatus;
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export function SettingsPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const session = useQuery({ queryKey: ["session"], queryFn: () => api<Session>("/api/session") });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api<Settings>("/api/settings") });
  const usage = useQuery({ queryKey: ["usage"], queryFn: () => api<Usage>("/api/usage") });
  const diagnostics = useQuery({ queryKey: ["diagnostics"], queryFn: () => api<Diagnostics>("/api/diagnostics") });
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showPin, setShowPin] = useState(false);
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const [interval, setInterval] = useState(20);
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    if (settings.data) setInterval(settings.data.syncIntervalMinutes);
  }, [settings.data]);
  useEffect(() => setAvatarFailed(false), [session.data?.connectedAccount?.profileImageUrl]);
  useEffect(() => {
    const handler = (event: Event) => {
      event.preventDefault();
      setInstallPrompt(event as BeforeInstallPromptEvent);
    };
    window.addEventListener("beforeinstallprompt", handler);
    return () => window.removeEventListener("beforeinstallprompt", handler);
  }, []);

  const update = useMutation({
    mutationFn: (patch: Partial<Settings>) => api<Settings>("/api/settings", { method: "PATCH", body: json(patch) }),
    onSuccess: (value) => {
      queryClient.setQueryData(["settings"], value);
      document.documentElement.dataset.theme = value.theme;
      localStorage.setItem("wox-theme", value.theme);
      toast.show("Settings saved.");
    },
    onError: (error) => toast.show(error.message, "error"),
  });
  const sync = useMutation({
    mutationFn: () => api<{ imported: number }>("/api/sync", { method: "POST" }),
    onSuccess: (value) => {
      toast.show(value.imported ? `Imported ${value.imported} interactions.` : "Already up to date.");
      void queryClient.invalidateQueries({ queryKey: ["diagnostics"] });
    },
    onError: (error) => toast.show(error.message, "error"),
  });
  const disconnect = useMutation({
    mutationFn: () => api<void>("/api/x/disconnect", { method: "POST" }),
    onSuccess: () => {
      queryClient.removeQueries({ queryKey: ["interactions"] });
      queryClient.removeQueries({ queryKey: ["interaction"] });
      queryClient.removeQueries({ queryKey: ["sync-status"] });
      void queryClient.invalidateQueries({ queryKey: ["session"] });
      toast.show("X account disconnected and its local Inbox cache cleared.");
    },
  });
  const purge = useMutation({
    mutationFn: () => api<void>("/api/settings/purge-cache", { method: "POST" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["interactions"] });
      toast.show("Local post and interaction cache purged.");
    },
  });
  const lock = useMutation({
    mutationFn: () => api<void>("/api/auth/lock", { method: "POST" }),
    onSuccess: () => {
      queryClient.clear();
      window.location.assign("/");
    },
  });

  const account = session.data?.connectedAccount;
  const mediaReconnectRequired = Boolean(account) && session.data?.mediaUploadAuthorized === false;
  const reconnectRequired = diagnostics.data?.connectionState === "reauthorization-required" || mediaReconnectRequired;
  const oauthMissing = diagnostics.data?.xMode === "real" && !diagnostics.data.oauthConfigured;
  return (
    <div className="page settings-page">
      <SettingsSection title="X account" description="One account, connected with OAuth 2.0 PKCE.">
        <div className="account-setting">
          {account?.profileImageUrl && !avatarFailed ? <img src={account.profileImageUrl} alt="" referrerPolicy="no-referrer" onError={() => setAvatarFailed(true)} /> : <CircleUserRound />}
          <div>{account ? <><strong>{account.name}</strong><span>@{account.username}</span></> : <><strong>No account connected</strong><span>Posting and inbox sync are paused.</span></>}</div>
          {account && reconnectRequired ? (
            <Button onClick={() => window.location.assign("/api/x/connect/start")}><RefreshCw size={16} /> Reconnect X</Button>
          ) : account ? (
            <Button variant="secondary" title="Disconnect and clear this account's local Inbox cache" onClick={() => disconnect.mutate()} disabled={disconnect.isPending}><Unplug size={16} /> Disconnect</Button>
          ) : (
            <Button onClick={() => window.location.assign("/api/x/connect/start")} disabled={oauthMissing}>Connect X <ChevronRight size={16} /></Button>
          )}
        </div>
        {reconnectRequired ? <div className="access-note"><AlertTriangle size={15} /><span>{mediaReconnectRequired ? "Reconnect once to authorize photo, GIF, and video attachments. Text posting remains available." : "The saved authorization expired or was revoked. Reconnect before syncing or posting."}</span></div> : null}
        {oauthMissing ? <div className="access-note"><AlertTriangle size={15} /><span>Real X OAuth is enabled. Add <code>X_CLIENT_ID</code> to the server’s <code>.env</code> and restart before connecting.</span></div> : null}
        <div className="access-note"><KeyRound size={15} /><span>API access: <strong>Self-serve</strong></span></div>
      </SettingsSection>

      <SettingsSection title="Appearance" description="Stored as a harmless preference; no account data enters browser storage.">
        <div className="theme-picker" role="radiogroup" aria-label="Theme">
          {(["system", "light", "dark"] as Theme[]).map((theme) => {
            const Icon = theme === "light" ? Sun : theme === "dark" ? Moon : CircleUserRound;
            return <button key={theme} role="radio" aria-checked={settings.data?.theme === theme} className={settings.data?.theme === theme ? "is-active" : ""} onClick={() => update.mutate({ theme })}><Icon size={18} /><span>{theme[0]!.toUpperCase() + theme.slice(1)}</span>{settings.data?.theme === theme ? <Check size={15} /> : null}</button>;
          })}
        </div>
      </SettingsSection>

      <SettingsSection title="Inbox reconciliation" description="The activity stream handles low latency; reconciliation repairs missed events and consumes read credits.">
        <div className="setting-row">
          <label htmlFor="sync-interval"><strong>Reconcile every</strong><span>5–1,440 minutes</span></label>
          <div className="number-input"><input id="sync-interval" type="number" min={5} max={1440} value={interval} onChange={(event) => setInterval(Number(event.target.value))} /><span>min</span></div>
          <Button variant="secondary" onClick={() => update.mutate({ syncIntervalMinutes: interval })} disabled={interval < 5 || interval > 1440 || update.isPending}>Save</Button>
        </div>
        <label className="toggle-row"><span><strong>Keep @ history to one month</strong><small>On by default. Initial and explicit older pulls will not request mentions older than 30 days.</small></span><input type="checkbox" checked={settings.data?.limitMentionHistoryToOneMonth ?? true} onChange={(event) => update.mutate({ limitMentionHistoryToOneMonth: event.target.checked })} /></label>
        <div className="setting-row">
          <div><strong>Manual synchronization</strong><span>Fetch new mentions since the last known post.</span></div>
          <Button variant="secondary" onClick={() => sync.mutate()} disabled={!account || sync.isPending}><RefreshCw size={16} className={sync.isPending ? "spin" : ""} /> Sync now</Button>
        </div>
      </SettingsSection>

      <SettingsSection title="API usage" description="Local operation counts; the X Developer Console remains authoritative for prices and credits.">
        <div className="usage-grid">
          <div><span>Standard posts</span><strong>{usage.data?.postsCreated ?? "—"}</strong></div>
          <div><span>URL posts</span><strong>{usage.data?.urlPostsCreated ?? "—"}</strong></div>
          <div><span>Replies</span><strong>{usage.data?.repliesCreated ?? "—"}</strong></div>
          <div><span>Post reads</span><strong>{usage.data?.reads ?? "—"}</strong></div>
        </div>
        <div className="cost-estimate">
          <span>Approximate write cost</span>
          <strong>{usage.data?.approximateCostUsd == null ? "Not configured" : `$${usage.data.approximateCostUsd.toFixed(3)}`}</strong>
          <small>{usage.data?.pricingNote}</small>
        </div>
        <label className="toggle-row"><span><strong>Warn before URL-bearing posts</strong><small>Useful when X assigns a higher write price to posts containing URLs.</small></span><input type="checkbox" checked={settings.data?.costWarnings ?? true} onChange={(event) => update.mutate({ costWarnings: event.target.checked })} /></label>
      </SettingsSection>

      <SettingsSection title="Security and local data" description="Sensitive values are server-side; drafts and UI preferences are browser-local.">
        <div className="button-list">
          <button onClick={() => setShowPin((value) => !value)}><KeyRound /><span><strong>Change PIN</strong><small>Other unlocked sessions will be signed out.</small></span><ChevronRight /></button>
          <button onClick={() => { if (window.confirm("Purge all cached posts and interactions? Your X connection remains intact.")) purge.mutate(); }}><Database /><span><strong>Purge local cache</strong><small>Deletes cached post text, media metadata, and inbox state.</small></span><ChevronRight /></button>
          <button onClick={() => setShowDiagnostics((value) => !value)}><AlertTriangle /><span><strong>Diagnostics</strong><small>Contains status and error codes, never tokens or post text.</small></span><ChevronRight /></button>
        </div>
        {showPin ? <PinForm onDone={() => setShowPin(false)} /> : null}
        {showDiagnostics ? <pre className="diagnostics">{JSON.stringify(diagnostics.data ?? {}, null, 2)}</pre> : null}
      </SettingsSection>

      <SettingsSection title="Install" description="Run wox as a focused desktop or mobile app.">
        <div className="setting-row"><div><strong>Progressive web app</strong><span>{installPrompt ? "Ready to install on this device." : "Use your browser’s install or Add to Home Screen action."}</span></div><Button variant="secondary" disabled={!installPrompt} onClick={() => { void installPrompt?.prompt(); setInstallPrompt(null); }}><Download size={16} /> Install</Button></div>
      </SettingsSection>

      <div className="settings-danger-row">
        <Button variant="danger" onClick={() => lock.mutate()} disabled={lock.isPending}><Lock size={16} /> Lock wox</Button>
        <span>Ends this browser session and clears in-memory account and inbox queries.</span>
      </div>
    </div>
  );
}

function SettingsSection({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return <section className="settings-section"><header><h2>{title}</h2><p>{description}</p></header><div className="settings-section-body">{children}</div></section>;
}

function PinForm({ onDone }: { onDone(): void }) {
  const toast = useToast();
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const mutation = useMutation({
    mutationFn: () => api<void>("/api/auth/pin", { method: "POST", body: json({ currentPin, newPin }) }),
    onSuccess: () => { toast.show("PIN changed."); onDone(); },
    onError: (error) => toast.show(error.message, "error"),
  });
  const submit = (event: FormEvent) => { event.preventDefault(); if (newPin === confirm) mutation.mutate(); };
  return <form className="pin-form" onSubmit={submit}><h3>Change PIN</h3><label>Current PIN<input type="password" value={currentPin} onChange={(event) => setCurrentPin(event.target.value)} autoComplete="current-password" /></label><label>New PIN or passphrase<input type="password" value={newPin} onChange={(event) => setNewPin(event.target.value)} autoComplete="new-password" /></label><label>Confirm new PIN<input type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} autoComplete="new-password" /></label>{confirm && newPin !== confirm ? <p className="form-error">The new PINs do not match.</p> : null}<div><Button type="button" variant="secondary" onClick={onDone}>Cancel</Button><Button type="submit" disabled={currentPin.length < 6 || newPin.length < 6 || newPin !== confirm || mutation.isPending}>Save PIN</Button></div></form>;
}
