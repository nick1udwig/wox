import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import type { MutationResult, Session, Settings } from "@wox/contracts";
import { Composer } from "../components/Composer";
import { api, json } from "../lib/api";

export function WritePage() {
  const [searchParams] = useSearchParams();
  const session = useQuery({ queryKey: ["session"], queryFn: () => api<Session>("/api/session") });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api<Settings>("/api/settings") });
  const focus = useMemo(() => searchParams.get("focus") === "1", [searchParams]);
  const connected = Boolean(session.data?.connectedAccount);

  return (
    <div className="page write-page">
      {!connected ? (
        <div className="callout callout--connection">
          <Lock aria-hidden="true" />
          <div><strong>Connect X before posting</strong><p>Open Settings to authorize one account. Drafting still works here in the meantime.</p></div>
        </div>
      ) : null}
      <Composer
        draftKey="top-level"
        costWarnings={settings.data?.costWarnings}
        disabled={!connected}
        disabledReason={!connected ? "Your draft is stored locally. Connect X in Settings when you are ready to send." : undefined}
        autoFocus={focus}
        onSend={(text, clientRequestId, mediaUploadIds) =>
          api<MutationResult>("/api/posts", { method: "POST", body: json({ text, clientRequestId, mediaUploadIds }) })
        }
      />
      <footer className="page-note"><span className="accent-pin" /> Drafts remain in this browser until you send or clear them.</footer>
    </div>
  );
}
