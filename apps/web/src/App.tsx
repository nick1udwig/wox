import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";
import type { Session, Settings } from "@wox/contracts";
import { AppShell } from "./components/AppShell";
import { Composer } from "./components/Composer";
import { ToastProvider } from "./components/Toast";
import { UnlockScreen } from "./components/UnlockScreen";
import { api } from "./lib/api";
import { useOnline } from "./hooks/useOnline";
import { InboxDetailPage } from "./pages/InboxDetailPage";
import { InboxPage } from "./pages/InboxPage";
import { OpenPage } from "./pages/OpenPage";
import { SettingsPage } from "./pages/SettingsPage";
import { WritePage } from "./pages/WritePage";

export function App() {
  const queryClient = useQueryClient();
  const online = useOnline();
  const session = useQuery({ queryKey: ["session"], queryFn: () => api<Session>("/api/session"), retry: false, staleTime: 0 });
  const settings = useQuery({
    queryKey: ["settings"],
    queryFn: () => api<Settings>("/api/settings"),
    enabled: session.data?.authenticated === true,
  });

  useEffect(() => {
    const invalidate = () => {
      queryClient.clear();
      void queryClient.invalidateQueries({ queryKey: ["session"] });
    };
    window.addEventListener("wox:unauthorized", invalidate);
    return () => window.removeEventListener("wox:unauthorized", invalidate);
  }, [queryClient]);

  useEffect(() => {
    const theme = settings.data?.theme ?? (localStorage.getItem("wox-theme") as Settings["theme"] | null) ?? "system";
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("wox-theme", theme);
  }, [settings.data?.theme]);

  useEffect(() => {
    if (online && session.isError) void session.refetch();
  }, [online, session.isError, session.refetch]);

  if (!online && (session.isPending || session.isError)) {
    return (
      <ToastProvider>
        <main className="offline-draft-shell">
          <section>
            <p className="eyebrow">Offline, intentionally</p>
            <h1>Your local draft is still here.</h1>
            <p>Wox cannot verify the server session until the connection returns, so account data stays hidden and sending remains disabled.</p>
            <Composer
              draftKey="top-level"
              disabledReason="Reconnect to verify your session and send this draft."
              onSend={async () => Promise.reject(new Error("Reconnect before posting."))}
            />
          </section>
        </main>
      </ToastProvider>
    );
  }
  if (session.isPending) {
    return <div className="app-loading"><span className="brand-mark">w<span>·</span></span><p>Opening a quiet space…</p></div>;
  }
  if (session.isError) {
    return <main className="fatal-state"><h1>wox could not start</h1><p>{session.error.message}</p><button onClick={() => session.refetch()}>Try again</button></main>;
  }
  if (!session.data.authenticated) {
    return <UnlockScreen setupRequired={session.data.setupRequired} onUnlocked={(value) => queryClient.setQueryData(["session"], value)} />;
  }

  return (
    <ToastProvider>
      <BrowserRouter>
        <AppShell session={session.data}>
          <Routes>
            <Route path="/write" element={<WritePage />} />
            <Route path="/inbox" element={<InboxPage />} />
            <Route path="/inbox/:postId" element={<InboxDetailPage />} />
            <Route path="/open" element={<OpenPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="*" element={<Navigate to="/write" replace />} />
          </Routes>
        </AppShell>
      </BrowserRouter>
    </ToastProvider>
  );
}
