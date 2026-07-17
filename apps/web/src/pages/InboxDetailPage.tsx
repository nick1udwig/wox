import { useEffect, useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CornerDownRight } from "lucide-react";
import { Link, useParams } from "react-router-dom";
import type { Interaction, InteractionThread, MutationResult, PostContext } from "@wox/contracts";
import { Composer } from "../components/Composer";
import { ContextStack } from "../components/ContextStack";
import { PostCard } from "../components/PostCard";
import { api, json } from "../lib/api";

interface DetailResponse {
  interaction: Interaction;
  context: PostContext;
  thread: InteractionThread;
}

export function InboxDetailPage() {
  const { postId = "" } = useParams();
  const queryClient = useQueryClient();
  const markedRead = useRef(false);
  const detail = useQuery({
    queryKey: ["interaction", postId],
    queryFn: () => api<DetailResponse>(`/api/interactions/${postId}`),
    enabled: Boolean(postId),
  });
  const read = useMutation({
    mutationFn: () => api<void>(`/api/interactions/${postId}/read`, { method: "POST" }),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["interactions"] }),
  });
  useEffect(() => {
    markedRead.current = false;
  }, [postId]);
  useEffect(() => {
    if (detail.data && !detail.data.interaction.readAt && !markedRead.current) {
      markedRead.current = true;
      read.mutate();
    }
  }, [detail.data, read]);

  if (detail.isPending) return <div className="page"><div className="skeleton-detail" /></div>;
  if (detail.isError) return <div className="page error-state"><h1>Interaction unavailable</h1><p>{detail.error.message}</p><Link to="/inbox">Back to Inbox</Link></div>;
  if (!detail.data) return null;

  return (
    <div className="page detail-page">
      <header className="page-header detail-header">
        <div>
          <Link className="back-link" to="/inbox"><ArrowLeft size={16} /> Inbox</Link>
          <h1>Conversation</h1>
          <p><CornerDownRight size={15} /> Direct context, bounded to four parents.</p>
        </div>
      </header>
      <ContextStack context={detail.data.context} />
      {detail.data.thread.outgoingReplies.length || detail.data.thread.laterResponses.length ? (
        <section className="thread-continuation" aria-label="Conversation continuation">
          {detail.data.thread.outgoingReplies.map((reply) => (
            <div key={reply.id}>
              <p className="eyebrow">You replied</p>
              <PostCard post={reply} compact />
            </div>
          ))}
          {detail.data.thread.laterResponses.map((response) => (
            <div key={response.post.id}>
              <p className="eyebrow">@{response.post.author.username} followed up</p>
              <PostCard post={response.post} compact />
            </div>
          ))}
        </section>
      ) : null}
      <section className="reply-section">
        <p className="eyebrow">Your reply</p>
        <Composer
          draftKey={`reply:${postId}`}
          compact
          submitLabel="Reply"
          placeholder={`Reply to @${detail.data.interaction.post.author.username}`}
          onSend={(text, clientRequestId, mediaUploadIds) =>
            api<MutationResult>(`/api/posts/${postId}/replies`, { method: "POST", body: json({ text, clientRequestId, mediaUploadIds }) })
          }
          onSent={() => void queryClient.invalidateQueries({ queryKey: ["interaction", postId] })}
        />
      </section>
    </div>
  );
}
