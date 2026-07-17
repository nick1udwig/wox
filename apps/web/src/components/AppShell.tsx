import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AtSign, CircleUserRound, Inbox, PenLine, Search, Settings, Wifi, WifiOff } from "lucide-react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import type { InteractionsPage, Session, SyncStatus } from "@wox/contracts";
import { api } from "../lib/api";
import { useOnline } from "../hooks/useOnline";

const destinations = [
  { to: "/write", label: "Write", icon: PenLine, key: "w" },
  { to: "/inbox", label: "Inbox", icon: Inbox, key: "i" },
  { to: "/open", label: "Open", icon: Search, key: "o" },
  { to: "/settings", label: "Settings", icon: Settings, key: "s" },
];

export function AppShell({ session, children }: { session: Session; children: ReactNode }) {
  const online = useOnline();
  const navigate = useNavigate();
  const location = useLocation();
  const [avatarFailed, setAvatarFailed] = useState(false);
  const sync = useQuery({
    queryKey: ["sync-status"],
    queryFn: () => api<SyncStatus>("/api/sync/status"),
    refetchInterval: 30_000,
  });
  const inbox = useQuery({
    queryKey: ["interactions", "unread-summary"],
    queryFn: () => api<InteractionsPage>("/api/interactions?filter=unread&limit=1"),
    refetchInterval: 30_000,
  });

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.matches("input, textarea, select, [contenteditable=true]") || event.metaKey || event.ctrlKey || event.altKey) return;
      const destination = destinations.find((item) => item.key === event.key.toLowerCase());
      if (destination) {
        event.preventDefault();
        navigate(destination.to);
      }
      if (event.key.toLowerCase() === "c") {
        event.preventDefault();
        navigate("/write?focus=1");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);

  useEffect(() => {
    window.scrollTo({ top: 0, left: 0, behavior: "auto" });
  }, [location.pathname]);

  useEffect(() => setAvatarFailed(false), [session.connectedAccount?.profileImageUrl]);

  const unread = inbox.data?.unreadCount ?? 0;
  return (
    <div className="app-shell">
      <aside className="side-rail" aria-label="Primary navigation">
        <NavLink to="/write" className="rail-logo" aria-label="wox Write">
          w<span>·</span>
        </NavLink>
        <nav>
          {destinations.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} className={({ isActive }) => `nav-item${isActive ? " is-active" : ""}`}>
              <span className="nav-icon-wrap">
                <Icon aria-hidden="true" />
                {to === "/inbox" && unread > 0 ? <span className="nav-badge">{unread > 99 ? "99+" : unread}</span> : null}
              </span>
              <span>{label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="rail-status" title={online ? "Online" : "Offline"}>
          {online ? <Wifi aria-hidden="true" /> : <WifiOff aria-hidden="true" />}
        </div>
      </aside>

      <main className="main-column" key={location.pathname}>
        {children}
      </main>

      <aside className="utility-rail" aria-label="Status">
        <div className="utility-account">
          {session.connectedAccount?.profileImageUrl && !avatarFailed ? (
            <img src={session.connectedAccount.profileImageUrl} alt="" referrerPolicy="no-referrer" onError={() => setAvatarFailed(true)} />
          ) : (
            <CircleUserRound aria-hidden="true" />
          )}
          <div>
            <span className="utility-label">Connected as</span>
            <strong>{session.connectedAccount ? `@${session.connectedAccount.username}` : "Not connected"}</strong>
          </div>
        </div>
        <div className="utility-stat">
          <span className={`status-dot status-dot--${sync.data?.state ?? "idle"}`} />
          <div>
            <span className="utility-label">Sync</span>
            <strong>{sync.data?.state === "syncing" ? "Syncing now" : sync.data?.lastSuccessfulSyncAt ? "Up to date" : "Not synced"}</strong>
          </div>
        </div>
        <div className="utility-stat">
          <AtSign aria-hidden="true" />
          <div>
            <span className="utility-label">Unread</span>
            <strong>{unread}</strong>
          </div>
        </div>
        <div className="shortcut-card">
          <span className="utility-label">Shortcuts</span>
          <dl>
            <div><dt><kbd>C</kbd></dt><dd>Compose</dd></div>
            <div><dt><kbd>I</kbd></dt><dd>Inbox</dd></div>
            <div><dt><kbd>O</kbd></dt><dd>Open post</dd></div>
          </dl>
        </div>
        <p className="utility-mantra">Nothing here is trying to keep you here.</p>
      </aside>

      <nav className="bottom-nav" aria-label="Primary navigation">
        {destinations.map(({ to, label, icon: Icon }) => (
          <NavLink key={to} to={to} className={({ isActive }) => (isActive ? "is-active" : "")}>
            <span className="nav-icon-wrap">
              <Icon aria-hidden="true" />
              {to === "/inbox" && unread > 0 ? <span className="nav-badge" /> : null}
            </span>
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
