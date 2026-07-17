import { z } from "zod";

export const errorCodeSchema = z.enum([
  "BAD_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "RATE_LIMITED",
  "X_NOT_CONNECTED",
  "X_REAUTHORIZATION_REQUIRED",
  "X_UNAVAILABLE",
  "X_INSUFFICIENT_CREDITS",
  "REPLY_NOT_ELIGIBLE",
  "INTERNAL_ERROR",
]);

export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: errorCodeSchema,
    message: z.string(),
    requestId: z.string().optional(),
    retryAfterSeconds: z.number().int().positive().optional(),
  }),
});

export type ErrorCode = z.infer<typeof errorCodeSchema>;
export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

export const interactionKindSchema = z.enum(["reply", "mention", "quote"]);
export const postAccessReasonSchema = z.enum([
  "own",
  "interaction",
  "interaction-context",
  "explicit-lookup",
]);

export type InteractionKind = z.infer<typeof interactionKindSchema>;
export type PostAccessReason = z.infer<typeof postAccessReasonSchema>;

export const xUserSchema = z.object({
  id: z.string(),
  name: z.string(),
  username: z.string(),
  profileImageUrl: z.string().url().nullable().default(null),
  protected: z.boolean().default(false),
  verified: z.boolean().default(false),
});

export const xMediaSchema = z.object({
  mediaKey: z.string(),
  type: z.enum(["photo", "video", "animated_gif", "unknown"]),
  url: z.string().url().nullable().default(null),
  previewImageUrl: z.string().url().nullable().default(null),
  width: z.number().int().positive().nullable().default(null),
  height: z.number().int().positive().nullable().default(null),
  altText: z.string().nullable().default(null),
  variants: z
    .array(
      z.object({
        url: z.string().url(),
        contentType: z.string().nullable().default(null),
        bitRate: z.number().int().nonnegative().nullable().default(null),
      }),
    )
    .default([]),
});

export const postReferenceSchema = z.object({
  type: z.enum(["replied_to", "quoted", "retweeted"]),
  id: z.string(),
});

export const xPostSchema = z.object({
  id: z.string(),
  text: z.string(),
  author: xUserSchema,
  createdAt: z.string().datetime(),
  conversationId: z.string().nullable().default(null),
  inReplyToUserId: z.string().nullable().default(null),
  references: z.array(postReferenceSchema).default([]),
  media: z.array(xMediaSchema).default([]),
  entities: z.record(z.string(), z.unknown()).default({}),
  accessReasons: z.array(postAccessReasonSchema).default([]),
  url: z.string().url(),
  ownedByConnectedAccount: z.boolean().default(false),
});

export type XUser = z.infer<typeof xUserSchema>;
export type XMedia = z.infer<typeof xMediaSchema>;
export type PostReference = z.infer<typeof postReferenceSchema>;
export type XPost = z.infer<typeof xPostSchema>;

export const replyEligibilitySchema = z.object({
  eligible: z.boolean(),
  reason: z
    .enum([
      "interaction",
      "mentions-connected-account",
      "owned-post",
      "self-serve-unsummoned",
      "not-connected",
      "post-unavailable",
    ])
    .nullable(),
  replyTargetToken: z.string().nullable(),
});

export type ReplyEligibility = z.infer<typeof replyEligibilitySchema>;

export const postContextSchema = z.object({
  target: xPostSchema,
  ancestors: z.array(xPostSchema).max(4),
  quote: xPostSchema.nullable(),
  replyEligibility: replyEligibilitySchema,
});

export type PostContext = z.infer<typeof postContextSchema>;

export const interactionSchema = z.object({
  post: xPostSchema,
  kind: interactionKindSchema,
  parent: xPostSchema.nullable(),
  firstSeenAt: z.string().datetime(),
  readAt: z.string().datetime().nullable(),
});

export type Interaction = z.infer<typeof interactionSchema>;

export const interactionThreadSchema = z.object({
  outgoingReplies: z.array(xPostSchema),
  laterResponses: z.array(interactionSchema),
});

export type InteractionThread = z.infer<typeof interactionThreadSchema>;

export const sessionSchema = z.object({
  authenticated: z.boolean(),
  setupRequired: z.boolean(),
  expiresAt: z.string().datetime().nullable(),
  connectedAccount: xUserSchema.nullable(),
  mediaUploadAuthorized: z.boolean().default(false),
});

export type Session = z.infer<typeof sessionSchema>;

export const unlockInputSchema = z.object({
  pin: z.string().min(6).max(128),
});

export const mediaKindSchema = z.enum(["image", "gif", "video"]);

export const mediaUploadSchema = z.object({
  id: z.string().uuid(),
  kind: mediaKindSchema,
  mimeType: z.string().min(1).max(100),
  fileName: z.string().min(1).max(255),
  sizeBytes: z.number().int().positive(),
  expiresAt: z.string().datetime(),
});

export type MediaKind = z.infer<typeof mediaKindSchema>;
export type MediaUpload = z.infer<typeof mediaUploadSchema>;

const postMutationShape = {
  text: z.string().max(25_000),
  clientRequestId: z.string().uuid(),
  mediaUploadIds: z.array(z.string().uuid()).max(4).default([]),
};

function requirePostContent(
  value: { text: string; mediaUploadIds: string[] },
  context: z.RefinementCtx,
): void {
  if (!value.text.trim() && value.mediaUploadIds.length === 0) {
    context.addIssue({ code: "custom", message: "A post must contain text or media.", path: ["text"] });
  }
}

export const createPostInputSchema = z.object(postMutationShape).superRefine(requirePostContent);

export const replyInputSchema = z
  .object({ ...postMutationShape, replyTargetToken: z.string().min(16).optional() })
  .superRefine(requirePostContent);

export const resolvePostInputSchema = z.object({
  value: z.string().trim().min(1).max(2048),
});

export const interactionFilterSchema = z.enum([
  "all",
  "replies",
  "mentions",
  "quotes",
  "unread",
]);

export const interactionsQuerySchema = z.object({
  filter: interactionFilterSchema.default("all"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});

export const interactionsPageSchema = z.object({
  items: z.array(interactionSchema),
  nextCursor: z.string().nullable(),
  unreadCount: z.number().int().nonnegative(),
});

export type InteractionFilter = z.infer<typeof interactionFilterSchema>;
export type InteractionsPage = z.infer<typeof interactionsPageSchema>;

export const themeSchema = z.enum(["system", "light", "dark"]);
export const xAccessLevelSchema = z.literal("SELF_SERVE");

export const settingsSchema = z.object({
  theme: themeSchema,
  syncIntervalMinutes: z.number().int().min(5).max(1440),
  contextDepth: z.number().int().min(1).max(4),
  costWarnings: z.boolean(),
  limitMentionHistoryToOneMonth: z.boolean(),
  xAccessLevel: xAccessLevelSchema,
});

export const updateSettingsSchema = settingsSchema.partial().refine(
  (value) => Object.keys(value).length > 0,
  "At least one setting must be provided",
);

export type Theme = z.infer<typeof themeSchema>;
export type XAccessLevel = z.infer<typeof xAccessLevelSchema>;
export type Settings = z.infer<typeof settingsSchema>;

export const syncStatusSchema = z.object({
  state: z.enum(["idle", "syncing", "error"]),
  streamConnected: z.boolean(),
  lastSuccessfulSyncAt: z.string().datetime().nullable(),
  lastStreamEventAt: z.string().datetime().nullable(),
  lastErrorCode: z.string().nullable(),
  newestPostId: z.string().nullable(),
});

export type SyncStatus = z.infer<typeof syncStatusSchema>;

export const usageSchema = z.object({
  postsCreated: z.number().int().nonnegative(),
  urlPostsCreated: z.number().int().nonnegative(),
  repliesCreated: z.number().int().nonnegative(),
  reads: z.number().int().nonnegative(),
  approximateCostUsd: z.number().nonnegative().nullable(),
  pricingNote: z.string(),
});

export type Usage = z.infer<typeof usageSchema>;

export const healthSchema = z.object({
  status: z.enum(["ok", "degraded"]),
  database: z.enum(["ok", "error"]),
  xConnected: z.boolean(),
  streamConnected: z.boolean(),
  reauthorizationRequired: z.boolean(),
  version: z.string(),
});

export type Health = z.infer<typeof healthSchema>;

export const mutationResultSchema = z.object({
  post: xPostSchema,
  replayed: z.boolean(),
});

export type MutationResult = z.infer<typeof mutationResultSchema>;

export const idParamSchema = z.object({
  postId: z.string().regex(/^\d{1,19}$/),
});

export const weightedLengthSchema = z.object({
  weightedLength: z.number().int().nonnegative(),
  valid: z.boolean(),
  maxWeightedLength: z.number().int().positive(),
});
