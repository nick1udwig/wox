import type { PostContext } from "@wox/contracts";
import { CornerDownRight, Quote } from "lucide-react";
import { PostCard } from "./PostCard";

export function ContextStack({ context, includeTarget = true }: { context: PostContext; includeTarget?: boolean }) {
  return (
    <div className="context-stack">
      {context.ancestors.map((post) => (
        <div className="context-item" key={post.id}>
          <span className="context-line" aria-hidden="true" />
          <PostCard post={post} compact />
        </div>
      ))}
      {includeTarget ? <PostCard post={context.target} /> : null}
      {context.quote ? (
        <div className="quoted-context">
          <p><Quote size={14} aria-hidden="true" /> Quoted post</p>
          <PostCard post={context.quote} compact />
        </div>
      ) : null}
      {context.ancestors.length ? <span className="context-caption"><CornerDownRight size={14} /> Direct context only</span> : null}
    </div>
  );
}

