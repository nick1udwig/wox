import type { MediaKind, XPost, XUser } from "@wox/contracts";

export interface MentionPage {
  posts: XPost[];
  context: XPost[];
  nextToken: string | null;
}

export interface PostBundle {
  post: XPost;
  context: XPost[];
}

export interface XActivityEvent {
  id: string;
  type: string;
  postId: string | null;
  receivedAt: string;
}

export interface MediaUploadInput {
  data: AsyncIterable<Uint8Array>;
  kind: MediaKind;
  mimeType: string;
  sizeBytes: number;
}

export interface XMediaUploadResult {
  mediaId: string;
  mediaKey: string | null;
  expiresAt: number;
}

export interface XGateway {
  getMe(): Promise<XUser>;
  getMentions(input: {
    userId: string;
    sinceId?: string;
    untilId?: string;
    startTime?: string;
    paginationToken?: string;
    limit: number;
    signal?: AbortSignal;
  }): Promise<MentionPage>;
  getPost(postId: string): Promise<PostBundle>;
  getPosts(postIds: string[], signal?: AbortSignal): Promise<PostBundle[]>;
  uploadMedia(input: MediaUploadInput): Promise<XMediaUploadResult>;
  createPost(input: { text: string; mediaIds?: string[] }): Promise<XPost>;
  reply(input: { postId: string; text: string; mediaIds?: string[] }): Promise<XPost>;
  ensureMentionSubscription(userId: string): Promise<void>;
  openActivityStream(signal?: AbortSignal): AsyncIterable<XActivityEvent>;
}

export interface GatewayProvider {
  getGateway(): Promise<XGateway>;
}
