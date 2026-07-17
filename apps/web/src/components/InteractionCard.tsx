import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { AtSign, Check, ExternalLink, MessageCircle, Quote, Reply } from "lucide-react";
import { Link } from "react-router-dom";
import type { Interaction, MutationResult } from "@wox/contracts";
import { Button } from "@wox/ui";
import { api, json } from "../lib/api";
import { Composer } from "./Composer";
import { PostCard } from "./PostCard";

const kindMeta = {
  reply: { label: "Reply", icon: Reply },
  mention: { label: "Mention", icon: AtSign },
  quote: { label: "Quote", icon: Quote },
};

export function InteractionCard({ interaction }: { interaction: Interaction }) {
  const [replying, setReplying] = useState(false);
  const queryClient = useQueryClient();
  const meta = kindMeta[interaction.kind];
  const KindIcon = meta.icon;
  const read = useMutation({
    mutationFn: () => api<void>(`/api/interactions/${interaction.post.id}/read`, { method: "POST" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["interactions"] });
    },
  });

  return (
    <article className={`interaction-card ${interaction.readAt ? "" : "is-unread"}`}>
      <header className="interaction-meta">
        <span className={`kind-label kind-label--${interaction.kind}`}><KindIcon size={14} /> {meta.label}</span>
        {!interaction.readAt ? <span className="unread-label"><span /> New</span> : null}
      </header>
      {interaction.parent ? (
        <div className="parent-preview">
          <span>{interaction.kind === "quote" ? "Quotes" : "In response to"}</span>
          <p>{interaction.parent.text}</p>
        </div>
      ) : null}
      <PostCard
        post={interaction.post}
        actions={
          <>
            <Button variant="quiet" onClick={() => { setReplying((value) => !value); if (!interaction.readAt) read.mutate(); }}>
              <MessageCircle size={16} /> Reply
            </Button>
            <Link className="button button--quiet" to={`/inbox/${interaction.post.id}`} onClick={() => !interaction.readAt && read.mutate()}>
              Open detail
            </Link>
            <a className="button button--quiet" href={interaction.post.url} target="_blank" rel="noreferrer">
              X <ExternalLink size={14} />
            </a>
            {interaction.readAt ? <span className="read-state"><Check size={14} /> Read</span> : null}
          </>
        }
      />
      {replying ? (
        <div className="inline-reply">
          <Composer
            compact
            draftKey={`reply:${interaction.post.id}`}
            placeholder={`Reply to @${interaction.post.author.username}`}
            submitLabel="Reply"
            onSend={(text, clientRequestId, mediaUploadIds) =>
              api<MutationResult>(`/api/posts/${interaction.post.id}/replies`, {
                method: "POST",
                body: json({ text, clientRequestId, mediaUploadIds }),
              })
            }
            onSent={() => {
              setReplying(false);
              void queryClient.invalidateQueries({ queryKey: ["interactions"] });
            }}
          />
        </div>
      ) : null}
    </article>
  );
}
