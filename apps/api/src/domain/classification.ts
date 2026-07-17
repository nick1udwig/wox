import type { InteractionKind, PostReference, XPost } from "@wox/contracts";

export interface ClassifiablePost {
  authorId: string;
  inReplyToUserId: string | null;
  references: PostReference[];
  mentionedUserIds?: string[];
}

export function classifyInteraction(post: ClassifiablePost, connectedUserId: string, ownedPostIds: Set<string>): InteractionKind {
  const repliedTo = post.references.find((reference) => reference.type === "replied_to");
  if (repliedTo && (post.inReplyToUserId === connectedUserId || ownedPostIds.has(repliedTo.id))) return "reply";
  const quoted = post.references.find((reference) => reference.type === "quoted");
  if (quoted && ownedPostIds.has(quoted.id)) return "quote";
  return "mention";
}

export function postMentionsUser(post: XPost, userId: string, username: string): boolean {
  const mentions = (post.entities.mentions ?? []) as Array<{ id?: string; username?: string }>;
  if (mentions.some((mention) => mention.id === userId || mention.username?.toLowerCase() === username.toLowerCase())) {
    return true;
  }
  return new RegExp(`(^|\\s)@${username}(?=\\b)`, "i").test(post.text);
}

