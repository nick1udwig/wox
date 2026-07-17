import { useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { ExternalLink, Search, ShieldAlert } from "lucide-react";
import type { MutationResult, PostContext } from "@wox/contracts";
import { Button } from "@wox/ui";
import { Composer } from "../components/Composer";
import { ContextStack } from "../components/ContextStack";
import { api, json } from "../lib/api";

export function OpenPage() {
  const [value, setValue] = useState("");
  const resolve = useMutation({
    mutationFn: () => api<PostContext>("/api/posts/resolve", { method: "POST", body: json({ value }) }),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value.trim()) resolve.mutate();
  };
  const eligibility = resolve.data?.replyEligibility;

  return (
    <div className="page open-page">
      <form className="resolve-form" onSubmit={submit}>
        <label htmlFor="post-url">X post URL or ID</label>
        <div>
          <Search aria-hidden="true" />
          <input
            id="post-url"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="https://x.com/user/status/…"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
          />
          <Button type="submit" disabled={!value.trim() || resolve.isPending}>{resolve.isPending ? "Opening…" : "Open"}</Button>
        </div>
        <p>Supports x.com, twitter.com, mobile/www variants, or a raw 1–19 digit ID.</p>
      </form>
      {resolve.isError ? <div className="error-state compact-state" role="alert"><h2>That post could not be opened</h2><p>{resolve.error.message}</p></div> : null}
      {resolve.data ? (
        <section className="open-result">
          <div className="section-label"><span>Selected post</span><a href={resolve.data.target.url} target="_blank" rel="noreferrer">Open in X <ExternalLink size={14} /></a></div>
          <ContextStack context={resolve.data} />
          <section className="reply-section">
            <p className="eyebrow">Reply</p>
            {!eligibility?.eligible ? (
              <div className="reply-restriction">
                <ShieldAlert aria-hidden="true" />
                <div><strong>This reply must happen in X.</strong><p>Self-serve API access permits replies only when this post mentioned your account or quoted one of its posts.</p></div>
                <a className="button button--secondary" href={resolve.data.target.url} target="_blank" rel="noreferrer">Open in X <ExternalLink size={15} /></a>
              </div>
            ) : null}
            <Composer
              compact
              draftKey={`reply:${resolve.data.target.id}`}
              submitLabel="Reply"
              placeholder={`Reply to @${resolve.data.target.author.username}`}
              disabled={!eligibility?.eligible}
              disabledReason={!eligibility?.eligible ? "The composer is disabled for this unsummoned post under self-serve access." : undefined}
              onSend={(text, clientRequestId, mediaUploadIds) =>
                api<MutationResult>(`/api/posts/${resolve.data.target.id}/replies`, {
                  method: "POST",
                  body: json({ text, clientRequestId, mediaUploadIds, replyTargetToken: eligibility?.replyTargetToken ?? undefined }),
                })
              }
            />
          </section>
        </section>
      ) : (
        <div className="open-promise">
          <div><span>1</span><p>One target post</p></div>
          <div><span>≤4</span><p>Direct parents</p></div>
          <div><span>0</span><p>Related recommendations</p></div>
        </div>
      )}
    </div>
  );
}
