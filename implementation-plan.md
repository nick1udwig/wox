# `wox` — “write-only x”

## One clarification

**Do you have Enterprise X API access?**

Current self-serve X API rules permit an API reply only when the original author has already “summoned” your account by mentioning it or quoting one of its posts. Therefore:

* Direct replies to inbox interactions: supported.
* Viewing any pasted X post: supported.
* Replying to an arbitrary pasted post: **not supported on self-serve**, unless that post already mentions/quotes you.
* Fallback: disabled reply composer with **Open in X**.
* Enterprise: verify unrestricted reply behavior during the API spike. ([X Developer Platform][1])

The plan below assumes **self-serve access** and includes that graceful fallback.

## Product contract

### Included

* One local operator.
* One connected X account.
* Create top-level posts.
* Attach up to four images, one GIF, or one video to a post or eligible reply.
* Inbox containing:

  * Replies to your posts.
  * Replies to your replies.
  * `@mentions`.
  * Quote posts referencing your posts.
* Reply to eligible interactions.
* Paste an `x.com` or `twitter.com` post URL and display that single post.
* Show only the minimum parent/quoted-post context needed to understand an interaction.
* Incoming image/video previews.
* Installable desktop/mobile PWA.

The user-mentions endpoint returns up to 800 recent mentions and includes replies and quote posts. Single-post lookup accepts one post ID. These provide the required read surface without using a home timeline. ([X Developer Platform][2])

### Explicitly excluded

* Home timeline.
* Following feed.
* Other users’ profile timelines.
* Search or discovery.
* Recommendations and trends.
* “More from this author.”
* Automatically loading complete public conversations.
* Likes and repost notifications in v1.
* Scheduling, analytics, account switching, moderation tooling.

## UX design

### Information architecture

Four primary destinations:

1. **Write**
2. **Inbox**
3. **Open**
4. **Settings**

No empty “Home” or feed screen. After unlock, `Write` is the default.

### Desktop

* Narrow left navigation rail.
* Center column, approximately 680px wide.
* Optional right utility column:

  * Connected account.
  * Sync state.
  * Unread count.
  * API-credit warning.
  * Keyboard shortcuts.
* No endless scrolling outside Inbox.

### Mobile

* Bottom navigation.
* Full-width interaction cards.
* Sticky reply/send action.
* Safe-area padding.
* Composer expands into a focused full-screen writing view.
* Swipe gestures avoided for critical actions.

### Visual language

* Near-black and warm-white surfaces.
* One electric accent color.
* Large, quiet typography.
* 14–18px card radii.
* Very light borders and shadows.
* Restrained transitions; reduced-motion support.
* Profile pictures provide most of the color.
* Dark/light/system themes.

### Screens

#### Write

* Large textarea.
* Weighted X character count.
* Autosaved local draft.
* Link recognition.
* Reply/quote context only when composing from Inbox/Open.
* Send confirmation only for destructive-looking edge cases:

  * Empty-visible text caused by whitespace.
  * Duplicate recent submission.
  * Expensive URL-bearing post, if cost warnings are enabled.
* Success state includes the created post and “View on X.”

X uses weighted character counting rather than simple string length and recommends its `twitter-text` library for accurate validation. ([X Developer Platform][3])

#### Inbox

Filters:

* All
* Replies
* Mentions
* Quotes
* Unread

Each card contains:

* Author and timestamp.
* Interaction text/media.
* Compact direct-parent context.
* Unread marker.
* Inline reply action.
* Open-on-X action.
* No author-profile navigation.

#### Interaction detail

A bounded conversation view:

* Direct parent or quoted post.
* Incoming interaction.
* Your reply, when created through `wox`.
* Later direct responses to your reply.
* Maximum parent traversal depth: four.
* Never fetch unrelated conversation branches.

#### Open

* Paste URL or raw post ID.
* Supported URL variants:

  * `x.com/{user}/status/{id}`
  * `twitter.com/{user}/status/{id}`
  * `www` and `mobile` variants
  * Query strings and fragments removed
* Render exactly one target post plus referenced parent/quote when necessary.
* Reply composer:

  * Enabled when X permits.
  * Disabled with an explanation under the self-serve restriction.
  * “Open in X” remains available.

#### Settings

* Connected X account.
* Connect/reconnect/disconnect.
* Change PIN.
* Theme.
* Inbox reconciliation interval.
* Manual sync.
* Local cache purge.
* API usage estimate.
* Diagnostics without tokens or post text.
* Explicit lock button.

## Architecture

```text
┌─────────────────────────────────────┐
│ Vite + React + TypeScript PWA       │
│ Write · Inbox · Open · Settings     │
└──────────────────┬──────────────────┘
                   │ same-origin /api
┌──────────────────▼──────────────────┐
│ Node.js + TypeScript + Fastify      │
│ PIN auth · OAuth · domain services  │
├──────────────────┬──────────────────┤
│ SQLite / Drizzle │ XGateway         │
│ cache + state    │ official XDK     │
├──────────────────┴──────────────────┤
│ Activity worker + mentions sync     │
└──────────────────┬──────────────────┘
                   │
             X API / X Activity
```

### Repository

```text
wox/
  apps/
    web/
    api/
  packages/
    contracts/
    ui/
    config/
  migrations/
  docker/
  package.json
  pnpm-workspace.yaml
```

### Frontend

* Vite.
* React.
* TypeScript.
* React Router.
* TanStack Query.
* Zod-generated/shared contracts.
* CSS variables plus scoped CSS modules.
* `vite-plugin-pwa`.
* IndexedDB for drafts and harmless UI preferences.
* No X credentials or access tokens in browser storage.

### Backend

* Node.js/TypeScript.
* Fastify.
* Official `@xdevplatform/xdk`.
* Zod validation.
* SQLite in WAL mode.
* Drizzle ORM and migrations.
* Structured JSON logging.
* Background activity-stream and reconciliation worker.
* Same process serves the compiled PWA in production.

The official TypeScript XDK supports user-context authentication, pagination, streaming, and typed clients. The current published release is `0.5.0`; pin the exact version rather than using a caret range. ([GitHub][4])

## X integration

### SDK isolation

All X calls go through one adapter:

```ts
export interface XGateway {
  getMe(): Promise<XUser>;

  getMentions(input: {
    sinceId?: string;
    paginationToken?: string;
    limit: number;
  }): Promise<MentionPage>;

  getPost(postId: string): Promise<PostBundle>;
  getPosts(postIds: string[]): Promise<PostBundle[]>;

  createPost(input: {
    text: string;
  }): Promise<XPost>;

  reply(input: {
    postId: string;
    text: string;
  }): Promise<XPost>;

  ensureMentionSubscription(userId: string): Promise<void>;
  openActivityStream(): AsyncIterable<XActivityEvent>;
}
```

The public quickstart currently shows `client.posts.getUserMentions(...)`, while the generated TypeScript source exposes `client.users.getMentions(...)`. Pinning the XDK and hiding it behind `XGateway` prevents this naming churn from spreading through the application. ([X Developer Platform][5])

### OAuth

Use OAuth 2.0 Authorization Code with PKCE.

Requested base scopes:

```text
tweet.read
users.read
tweet.write
media.write
offline.access
```

Flow:

1. User unlocks `wox` with the PIN.
2. Backend creates PKCE verifier, challenge, and OAuth state.
3. Browser visits X authorization.
4. Callback validates state and exchanges the code.
5. Backend fetches the connected account.
6. Access and refresh tokens are encrypted and stored.
7. Initial interaction synchronization begins.

X OAuth access tokens otherwise expire after two hours; `offline.access` provides a refresh token for unattended renewal. ([X Developer Platform][6])

### Posting

Official XDK calls:

```ts
await client.posts.create({
  text,
});

await client.posts.create({
  text,
  reply: {
    inReplyToTweetId: targetPostId,
  },
});
```

Outgoing attachments remain browser-local while drafting. On submission, the backend validates the declared size and file signature, streams each file through X's initialize/append/finalize/status media flow, and passes the resulting media IDs to `client.posts.create`. The local upload IDs are account-bound, expire with X's media ID, and are consumed after a successful post.

The backend adds application-level idempotency because a browser retry must not create duplicate posts. Official XDK creation and reply shapes are documented by X. ([X Developer Platform][7])

### Interaction synchronization

Use a hybrid model.

#### Low-latency path

* Subscribe to `post.mention.create` for the connected user.
* Maintain a persistent HTTP activity stream.
* Treat events as synchronization triggers, not the sole record.
* Reconnect with exponential backoff.
* Deduplicate by event identifier and post ID.

X Activity supports persistent HTTP streams and a `post.mention.create` event. Mention events are private and require the affected user’s OAuth 2.0 authorization. This outbound persistent connection is preferable to a public webhook for a tailnet-hosted service. ([X Developer Platform][8])

#### Canonical reconciliation path

The mentions timeline remains authoritative:

* Initial import: only the newest page; do not automatically walk backward into history.
* Record newest post ID.
* Subsequent calls use `sinceId` and paginate only when more new interactions remain.
* Process and display every page newest-first.
* Pull one older page only after an explicit user action, using `untilId` from the oldest cached interaction.
* By default, apply a configurable 30-day `startTime` boundary to initial and older pulls.
* Run after startup, stream reconnection, manual refresh, and periodically.
* Paginate only when required.
* Hydrate missing direct parents separately.
* Batch parent lookups, up to 100 IDs per request. ([GitHub][9])

Suggested reconciliation cadence:

* Immediately at startup.
* Immediately after a prolonged stream disconnect.
* Every 15–30 minutes while the backend is running.
* Manual refresh from Inbox.

Make the interval configurable because API reads consume credits.

### Classification

```ts
type InteractionKind = "reply" | "mention" | "quote";
```

Rules:

* `reply`: references `replied_to`, directed to the connected account or one of its posts.
* `quote`: references a post owned by the connected account using `quoted`.
* `mention`: returned by the mentions endpoint but not classified above.
* A response to your response is simply another direct reply whose parent is your earlier reply.

### Requested X fields

```text
Post:
author_id
created_at
conversation_id
entities
in_reply_to_user_id
referenced_tweets
reply_settings
attachments
note_tweet

Expansions:
author_id
in_reply_to_user_id
referenced_tweets.id
referenced_tweets.id.author_id
attachments.media_keys

User:
id
name
username
profile_image_url
protected
verified

Media:
type
url
preview_image_url
width
height
alt_text
variants
```

## Hard “no timeline” enforcement

This restriction belongs in the backend, not merely the interface.

Every cached post receives an access reason:

```ts
type PostAccessReason =
  | "own"
  | "interaction"
  | "interaction-context"
  | "explicit-lookup";
```

The API returns a post only when one of those reasons exists.

Additional controls:

* `XGateway` exposes no home-timeline method.
* No search method.
* No user-posts method.
* No endpoint accepts a username for browsing.
* Direct lookup requires either:

  * Existing authorized cache membership, or
  * A user-submitted URL/ID processed by `/posts/resolve`.
* Context traversal stops at the configured depth.
* CI test fails if forbidden X paths are introduced:

  * Reverse-chronological home timeline.
  * User timeline.
  * Recent/full-archive search.
  * Filtered-stream search rules.

## Backend HTTP API

```text
POST /api/auth/unlock
POST /api/auth/lock
GET  /api/session

GET  /api/x/connect/start
GET  /api/x/connect/callback
POST /api/x/disconnect
GET  /api/x/me

POST /api/posts
POST /api/posts/resolve
GET  /api/posts/:postId/context
POST /api/posts/:postId/replies

GET  /api/interactions
GET  /api/interactions/:postId
POST /api/interactions/:postId/read
POST /api/interactions/read-all

POST /api/sync
POST /api/sync/older
GET  /api/sync/status

GET   /api/settings
PATCH /api/settings
GET   /api/health
```

### Mutation idempotency

Every create/reply request includes:

```ts
{
  text: string;
  clientRequestId: string;
}
```

`clientRequestId` has a unique database constraint. A retry returns the earlier successful result instead of posting again.

### Explicit lookup authorization

`POST /api/posts/resolve`:

1. Parses and validates the URL.
2. Extracts the 1–19 digit post ID.
3. Fetches the single post.
4. Stores `explicit-lookup` access.
5. Returns a short-lived signed `replyTargetToken`.
6. Computes reply eligibility.

The token prevents turning the reply endpoint into a generic arbitrary-ID API.

## Database model

### `app_settings`

* PIN hash.
* Session lifetime.
* Theme default.
* Sync interval.
* Context-depth limit.
* Default-on one-month mention-history limit.

### `local_sessions`

* Session ID.
* Hashed bearer value.
* Created, last-seen, and expiry timestamps.

### `x_accounts`

* X user ID.
* Username/display name/avatar.
* Encrypted access token.
* Encrypted refresh token.
* Token expiry.
* Granted scopes.
* Connection state.

### `x_users`

* Minimal cached author records.
* Cache timestamp.

### `x_posts`

* Post ID.
* Author.
* Text.
* Created time.
* Conversation ID.
* Parent user.
* References, entities, and media as JSON.
* Cache timestamp.

### `post_access`

* Post ID.
* Access reason.
* Source interaction.
* Optional expiration for explicit lookups.

### `interactions`

* Interaction post ID.
* Kind.
* Parent post ID.
* First-seen timestamp.
* Read timestamp.
* Hidden timestamp.

### `post_operations`

* Unique `clientRequestId`.
* Operation type.
* Target post.
* Pending/success/failure state.
* Resulting X post ID.
* Sanitized error code.

### `sync_state`

* Newest processed post ID.
* Pagination state.
* Last successful sync.
* Last stream event.
* Last error.

### `activity_events`

* Event identifier.
* Event type.
* Received timestamp.
* Deduplication constraint.

### `oauth_transactions`

* Hashed OAuth state.
* Encrypted PKCE verifier.
* Local session ID.
* Expiration.

## PIN and token security

Tailnet membership remains the main network boundary; the PIN protects against another authorized tailnet user opening the app.

Implementation:

* First-run PIN setup through a local CLI or one-time setup secret.
* Argon2id PIN hash.
* Minimum six digits; longer passphrases accepted.
* Rate limit failed attempts by IP and installation.
* Incremental delay after repeated failures.
* Successful unlock creates a random opaque session.
* Only the session hash is stored.
* Cookie:

  * `HttpOnly`
  * `Secure` in production
  * `SameSite=Lax`, allowing the X OAuth return navigation
  * Configurable expiry
* Explicit Lock destroys the server session and purges frontend query caches.
* X tokens encrypted with AES-256-GCM using `WOX_TOKEN_KEY`.
* OAuth state and PKCE verifier tied to the unlocked session.
* Same-origin deployment; no permissive CORS.
* Mutation origin checks.
* CSP and standard security headers.
* Logs exclude tokens, PINs, OAuth codes, and post bodies.

### Service-worker policy

Cache:

* HTML shell.
* JavaScript/CSS.
* Icons and static fonts.

Never cache:

* `/api/**`
* Interaction responses.
* User avatars/media requiring authorization.
* Account information.

Offline behavior:

* Existing composer draft remains available.
* Sending is disabled.
* No automatic offline post queue; reconnecting requires an explicit send to avoid duplicate or stale posts.

## Deployment

Recommended production shape:

```text
Tailnet client
        │ HTTP over the encrypted tailnet
        ▼
0.0.0.0:<port>
Fastify API + compiled Vite assets
        │
        ├── SQLite persistent volume
        └── outbound X API connections
```

* Single Docker container or systemd service.
* Bind the application server to all interfaces, including an existing Tailscale interface.
* Access the server directly through its tailnet IP or MagicDNS name.
* Register the exact configured callback URL in the X developer app.
* Validate that callback URL during the initial API spike.
* Daily SQLite backup.
* Graceful shutdown checkpoints stream and sync state.
* Health endpoint distinguishes:

  * Process healthy.
  * Database healthy.
  * X connected.
  * Stream connected.
  * Reauthorization needed.

## Implementation phases

### Phase 0 — X capability spike

* Create/configure X developer app.
* Confirm self-serve versus Enterprise.
* Purchase/configure API credits.
* Register the tailnet callback.
* Pin `@xdevplatform/xdk@0.5.0`.
* Compile-test actual SDK method names.
* Exercise:

  * OAuth PKCE.
  * `getMe`.
  * Create/delete test post.
  * Single-post lookup.
  * Mentions pagination and `sinceId`.
  * Eligible reply.
  * Arbitrary unsummoned reply.
  * Activity subscription and persistent stream.
* Save sanitized response fixtures.
* Produce a tested capability matrix.

**Acceptance:** every required X operation has a verified method, auth mode, scope, and known failure behavior.

### Phase 1 — Foundation and PIN gate

* Monorepo and shared contracts.
* Fastify server.
* SQLite migrations.
* PIN setup/unlock/lock/session lifecycle.
* Responsive application shell.
* PWA manifest and static asset service worker.
* Error envelope and logging.

**Acceptance:** no route or cached account data is available before PIN unlock.

### Phase 2 — X connection

* OAuth start/callback.
* Encrypted token persistence.
* Atomic refresh-token rotation.
* Connected-account display.
* Reconnect/disconnect.
* `XGateway` implementation.
* SDK fixture tests.

**Acceptance:** connection survives a backend restart and refreshes without user intervention.

### Phase 3 — Write and Open

* Weighted character validation.
* Draft autosave.
* Top-level post creation.
* Duplicate-request protection.
* URL/ID parser.
* Single-post lookup.
* Bounded context renderer.
* Reply eligibility result and self-serve fallback.

**Acceptance:** create a post, paste a URL, view exactly that post, and reply whenever X permits.

### Phase 4 — Inbox

* Initial mentions import.
* Incremental `sinceId` reconciliation.
* Activity mention subscription.
* Persistent stream/reconnect logic.
* Interaction classification.
* Direct-parent hydration.
* Unread/read state.
* Inline and detail reply flows.

**Acceptance:** reply, mention, quote, and response-to-response test cases all enter Inbox without any timeline/search request.

### Phase 5 — PWA and visual polish

* Mobile bottom navigation.
* Desktop rails.
* Theme support.
* Keyboard shortcuts.
* Accessible focus handling.
* Reduced motion.
* Skeleton/error/empty states.
* Installability.
* Offline draft behavior.
* Cache purge on lock.

**Acceptance:** complete primary flows on desktop and narrow mobile viewports using keyboard and touch.

### Phase 6 — Operations and hardening

* Docker/systemd packaging.
* Direct tailnet access configuration.
* Health and diagnostics.
* Backup/restore commands.
* Stream recovery.
* Rate-limit and insufficient-credit states.
* Usage ledger.
* Log rotation.
* CI forbidden-endpoint test.

**Acceptance:** restart/reboot recovery, token refresh, stream reconnection, database restore, and lock behavior verified.

## Testing

### Unit

* X URL parser.
* Post-ID validation.
* Weighted character count.
* Interaction classification.
* Post-access policy.
* Context-depth enforcement.
* PIN hashing and session expiry.
* Token encryption.
* Idempotency.

### Integration

* OAuth state and PKCE lifecycle.
* Refresh-token rotation.
* Mentions pagination.
* `sinceId` synchronization.
* Explicit `untilId` history pulls and the default 30-day boundary.
* Activity-event deduplication.
* Missing-parent hydration.
* 429 handling.
* Deleted/protected/unavailable posts.
* Insufficient credits.
* Unsummoned reply rejection.
* Database migrations.

### End-to-end

Playwright:

* Locked app.
* PIN unlock.
* Connect X fixture account.
* Write post.
* Paste post URL.
* View and reply to an interaction.
* Mark unread/read.
* Mobile layout.
* Offline draft.
* Explicit lock and browser-cache purge.

### Architectural invariant

A test transport records all requested X paths and rejects anything outside the allowlist:

```text
/users/me
/users/:id/mentions
/tweets/:id
/tweets?ids=...
POST /tweets
/activity/subscriptions
/activity/stream
OAuth token endpoints
```

## API cost handling

X currently uses prepaid pay-per-use credits. As of July 15, 2026, its published table lists:

* Standard post creation: **$0.015**
* Post creation containing a URL: **$0.200**
* “Summoned” post creation: **$0.010**

Prices are subject to change, and the Developer Console is the authoritative current source. `wox` should therefore avoid hard-coded billing assumptions, minimize polling, show approximate local usage, and surface low-credit/API rejection states clearly. ([X Developer Platform][10])

## Definition of done

* PIN required before any application data.
* One persistent OAuth-connected X account.
* Top-level posting works.
* Direct replies, mentions, quotes, and replies-to-replies appear in Inbox.
* Eligible replies work with duplicate protection.
* Pasted links display one explicitly selected post.
* Self-serve reply limitation has a clear fallback.
* No home timeline, profile timeline, search, recommendations, or unrelated conversation branches.
* Installable and polished on desktop and mobile.
* Recoverable after backend restart and X stream interruption.
* Automated tests enforce the “write-only X” boundary.

**Only unresolved input:** Enterprise versus self-serve X API access.

[1]: https://docs.x.com/x-api/posts/manage-tweets/introduction "Manage Posts on the X API v2 - X"
[2]: https://docs.x.com/x-api/posts/timelines/introduction "Timelines - X"
[3]: https://docs.x.com/fundamentals/counting-characters "Counting Characters - X"
[4]: https://github.com/xdevplatform/xdk-typescript "GitHub - xdevplatform/xdk-typescript: TypeScript repo for the XDK auto-generated code. · GitHub"
[5]: https://docs.x.com/x-api/posts/timelines/quickstart/user-mention-quickstart "User Mentions Timeline - X"
[6]: https://docs.x.com/fundamentals/authentication/oauth-2-0/authorization-code "OAuth 2.0 Authorization Code Flow with PKCE - X"
[7]: https://docs.x.com/x-api/posts/manage-tweets/quickstart "X API v2 manage Posts quickstart - X"
[8]: https://docs.x.com/x-api/activity/introduction "X Activity API for streaming user event data - X"
[9]: https://raw.githubusercontent.com/xdevplatform/xdk-typescript/main/src/users/client.ts "raw.githubusercontent.com"
[10]: https://docs.x.com/x-api/getting-started/pricing "X API pay-per-usage pricing and credits - X"
