import { CircleUserRound, ExternalLink, Film, Image as ImageIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { XPost } from "@wox/contracts";
import { relativeTime } from "../lib/time";
import styles from "./PostCard.module.css";

export function PostCard({
  post,
  compact = false,
  actions,
  className = "",
}: {
  post: XPost;
  compact?: boolean;
  actions?: ReactNode;
  className?: string;
}) {
  const [avatarFailed, setAvatarFailed] = useState(false);
  return (
    <article className={`${styles.card} ${compact ? styles.compact : ""} ${className}`.trim()} data-post-id={post.id}>
      <header className={styles.header}>
        {post.author.profileImageUrl && !avatarFailed ? (
          <img className={styles.avatar} src={post.author.profileImageUrl} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setAvatarFailed(true)} />
        ) : (
          <span className={`${styles.avatar} ${styles.avatarFallback}`}><CircleUserRound aria-hidden="true" /></span>
        )}
        <div className={styles.author}>
          <strong>{post.author.name}</strong>
          <span>@{post.author.username}</span>
        </div>
        <a className={styles.timestamp} href={post.url} target="_blank" rel="noreferrer" title="View on X">
          {relativeTime(post.createdAt)} <ExternalLink size={12} aria-hidden="true" />
        </a>
      </header>
      {post.text ? <p className={styles.text}>{linkify(post.text)}</p> : null}
      {post.media.length ? (
        <div className={styles.mediaGrid}>
          {post.media.map((media) => {
            const preview = media.url ?? media.previewImageUrl;
            if (!preview) {
              const Icon = media.type === "photo" ? ImageIcon : Film;
              return <div className={styles.mediaPlaceholder} key={media.mediaKey}><Icon aria-hidden="true" /><span>{media.altText ?? "Media attachment"}</span></div>;
            }
            if (media.type === "video" || media.type === "animated_gif") {
              const video = media.variants.find((variant) => variant.contentType?.startsWith("video/"))?.url;
              return video ? (
                <video key={media.mediaKey} controls={media.type === "video"} autoPlay={media.type === "animated_gif"} muted loop playsInline poster={media.previewImageUrl ?? undefined}>
                  <source src={video} />
                </video>
              ) : (
                <img key={media.mediaKey} src={preview} alt={media.altText ?? "Post media preview"} loading="lazy" referrerPolicy="no-referrer" />
              );
            }
            return <img key={media.mediaKey} src={preview} alt={media.altText ?? "Post image"} loading="lazy" referrerPolicy="no-referrer" />;
          })}
        </div>
      ) : null}
      {actions ? <footer className={styles.actions}>{actions}</footer> : null}
    </article>
  );
}

function linkify(text: string): ReactNode[] {
  const urlPattern = /https?:\/\/[^\s]+/gi;
  const output: ReactNode[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(urlPattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) output.push(text.slice(lastIndex, index));
    const raw = match[0];
    const trailing = raw.match(/[),.!?]+$/)?.[0] ?? "";
    const url = trailing ? raw.slice(0, -trailing.length) : raw;
    output.push(<a key={`${index}-${url}`} href={url} target="_blank" rel="noreferrer">{url}</a>);
    if (trailing) output.push(trailing);
    lastIndex = index + raw.length;
  }
  if (lastIndex < text.length) output.push(text.slice(lastIndex));
  return output;
}
