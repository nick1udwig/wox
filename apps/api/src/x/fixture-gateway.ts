import type { PostReference, XPost, XUser } from "@wox/contracts";
import type { MediaUploadInput, MentionPage, PostBundle, XActivityEvent, XGateway, XMediaUploadResult } from "./gateway";

const connectedUser: XUser = {
  id: "100000000000000001",
  name: "Wox Operator",
  username: "wox_operator",
  profileImageUrl: null,
  protected: false,
  verified: false,
};

const ada: XUser = {
  id: "200000000000000002",
  name: "Ada Rivera",
  username: "ada_builds",
  profileImageUrl: "https://images.unsplash.com/photo-1494790108377-be9c29b29330?w=128&h=128&fit=crop",
  protected: false,
  verified: true,
};

const lin: XUser = {
  id: "300000000000000003",
  name: "Lin Cho",
  username: "lincho",
  profileImageUrl: "https://images.unsplash.com/photo-1534528741775-53994a69daeb?w=128&h=128&fit=crop",
  protected: false,
  verified: false,
};

function makePost(input: {
  id: string;
  author: XUser;
  text: string;
  createdAt: string;
  references?: PostReference[];
  inReplyToUserId?: string | null;
  entities?: Record<string, unknown>;
  media?: XPost["media"];
}): XPost {
  return {
    id: input.id,
    author: input.author,
    text: input.text,
    createdAt: input.createdAt,
    conversationId: input.references?.[0]?.id ?? input.id,
    inReplyToUserId: input.inReplyToUserId ?? null,
    references: input.references ?? [],
    entities: input.entities ?? {},
    media: input.media ?? [],
    accessReasons: [],
    url: `https://x.com/${input.author.username}/status/${input.id}`,
    ownedByConnectedAccount: input.author.id === connectedUser.id,
  };
}

const seededPosts = [
  makePost({
    id: "1900000000000000001",
    author: connectedUser,
    text: "A quieter way to write on X.",
    createdAt: "2026-07-14T16:30:00.000Z",
  }),
  makePost({
    id: "1900000000000000002",
    author: ada,
    text: "@wox_operator This focused workflow is exactly what I wanted. How are drafts stored?",
    createdAt: "2026-07-14T17:04:00.000Z",
    references: [{ type: "replied_to", id: "1900000000000000001" }],
    inReplyToUserId: connectedUser.id,
    entities: { mentions: [{ id: connectedUser.id, username: connectedUser.username }] },
  }),
  makePost({
    id: "1900000000000000003",
    author: lin,
    text: "@wox_operator Is there a no-timeline X client?",
    createdAt: "2026-07-14T18:12:00.000Z",
    entities: { mentions: [{ id: connectedUser.id, username: connectedUser.username }] },
  }),
  makePost({
    id: "1900000000000000004",
    author: lin,
    text: "This is a thoughtful constraint: write and respond without falling into a feed.",
    createdAt: "2026-07-14T19:47:00.000Z",
    references: [{ type: "quoted", id: "1900000000000000001" }],
  }),
  makePost({
    id: "1900000000000000005",
    author: connectedUser,
    text: "Drafts never leave your browser until you press Post.",
    createdAt: "2026-07-14T20:02:00.000Z",
    references: [{ type: "replied_to", id: "1900000000000000002" }],
    inReplyToUserId: ada.id,
  }),
  makePost({
    id: "1900000000000000006",
    author: ada,
    text: "@wox_operator Perfect — thank you!",
    createdAt: "2026-07-14T20:16:00.000Z",
    references: [{ type: "replied_to", id: "1900000000000000005" }],
    inReplyToUserId: connectedUser.id,
    entities: { mentions: [{ id: connectedUser.id, username: connectedUser.username }] },
  }),
  makePost({
    id: "1899999999999999999",
    author: ada,
    text: "A single public post that did not summon the operator.",
    createdAt: "2026-07-13T09:30:00.000Z",
    media: [
      {
        mediaKey: "fixture-photo",
        type: "photo",
        url: "https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=1200",
        previewImageUrl: "https://images.unsplash.com/photo-1516321318423-f06f85e504b3?w=800",
        width: 1200,
        height: 800,
        altText: "A laptop on a desk",
        variants: [],
      },
    ],
  }),
];

export class FixtureXGateway implements XGateway {
  private readonly posts = new Map(seededPosts.map((post) => [post.id, structuredClone(post)]));
  private sequence = BigInt("1950000000000000000");

  get fixtureAccount(): XUser {
    return structuredClone(connectedUser);
  }

  async getMe(): Promise<XUser> {
    return this.fixtureAccount;
  }

  async getMentions(input: {
    userId: string;
    sinceId?: string;
    untilId?: string;
    startTime?: string;
    paginationToken?: string;
    limit: number;
    signal?: AbortSignal;
  }): Promise<MentionPage> {
    const interactionIds = new Set([
      "1900000000000000002",
      "1900000000000000003",
      "1900000000000000004",
      "1900000000000000006",
    ]);
    const posts = [...this.posts.values()]
      .filter((post) => interactionIds.has(post.id))
      .filter((post) => !input.sinceId || BigInt(post.id) > BigInt(input.sinceId))
      .filter((post) => !input.untilId || BigInt(post.id) <= BigInt(input.untilId))
      .filter((post) => !input.startTime || new Date(post.createdAt).getTime() >= new Date(input.startTime).getTime())
      .sort((left, right) => (BigInt(left.id) > BigInt(right.id) ? -1 : 1))
      .slice(0, input.limit)
      .map((post) => structuredClone(post));
    const contextIds = new Set(posts.flatMap((post) => post.references.map((reference) => reference.id)));
    const context = [...contextIds]
      .map((id) => this.posts.get(id))
      .filter((post): post is XPost => Boolean(post))
      .map((post) => structuredClone(post));
    return { posts, context, nextToken: null };
  }

  async getPost(postId: string): Promise<PostBundle> {
    const post = this.posts.get(postId);
    if (!post) {
      const error = new Error("Post not found") as Error & { status: number };
      error.status = 404;
      throw error;
    }
    return { post: structuredClone(post), context: this.contextFor(post) };
  }

  async getPosts(postIds: string[], _signal?: AbortSignal): Promise<PostBundle[]> {
    return Promise.all(postIds.map((postId) => this.getPost(postId)));
  }

  async uploadMedia(input: MediaUploadInput): Promise<XMediaUploadResult> {
    let received = 0;
    for await (const chunk of input.data) received += chunk.byteLength;
    if (received !== input.sizeBytes) throw new Error("Fixture media size mismatch");
    this.sequence += 1n;
    const mediaId = this.sequence.toString();
    return { mediaId, mediaKey: `fixture_${mediaId}`, expiresAt: Date.now() + 24 * 60 * 60_000 };
  }

  async createPost(input: { text: string; mediaIds?: string[] }): Promise<XPost> {
    return this.create(input.text, []);
  }

  async reply(input: { postId: string; text: string; mediaIds?: string[] }): Promise<XPost> {
    const target = this.posts.get(input.postId);
    if (!target) throw Object.assign(new Error("Post not found"), { status: 404 });
    return this.create(input.text, [{ type: "replied_to", id: input.postId }], target.author.id);
  }

  async ensureMentionSubscription(_userId: string): Promise<void> {}

  async *openActivityStream(signal?: AbortSignal): AsyncIterable<XActivityEvent> {
    // Keep the fixture stream connected without timers or network activity.
    if (signal?.aborted) return;
    // A pending promise does not keep Node alive and resolves during graceful shutdown.
    await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
  }

  private create(text: string, references: PostReference[], inReplyToUserId: string | null = null): XPost {
    this.sequence += 1n;
    const id = this.sequence.toString();
    const post = makePost({
      id,
      author: connectedUser,
      text,
      createdAt: new Date().toISOString(),
      references,
      inReplyToUserId,
    });
    this.posts.set(id, post);
    return structuredClone(post);
  }

  private contextFor(post: XPost): XPost[] {
    return post.references
      .map((reference) => this.posts.get(reference.id))
      .filter((item): item is XPost => Boolean(item))
      .map((item) => structuredClone(item));
  }
}
