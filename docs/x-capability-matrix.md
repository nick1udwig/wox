# X capability matrix

This matrix separates what the repository can verify without credentials from the live checks that must run against the operator’s self-serve X developer application. It intentionally does not claim a production X capability that has only been exercised with fixtures. Wox has no Enterprise access mode or override.

| Capability | SDK surface pinned at `@xdevplatform/xdk@0.5.0` | Automated status | Live-account status |
| --- | --- | --- | --- |
| OAuth 2.0 Authorization Code + PKCE | `OAuth2`, `generateCodeVerifier`, `generateCodeChallenge`, `exchangeCode` | State/session binding and encrypted verifier lifecycle implemented and integration-tested | Requires registered callback and credentials |
| Refresh-token rotation | `OAuth2.refreshToken` | Encrypted atomic replacement implemented; missing/failed refresh marks reauthorization required | Requires an expiring real token |
| Connected account | `client.users.getMe` | SDK method compile-tested; fixture connection survives database use | Requires OAuth account |
| Create top-level post | `client.posts.create({ text })` | SDK call compile-tested; idempotency and fixture result tested | Create/delete test post required |
| Reply | `client.posts.create({ text, reply: { inReplyToTweetId } })` | SDK call compile-tested; eligible fixture reply policy tested | Test both summoned and arbitrary unsummoned targets |
| Media attachment | `client.media.initializeUpload/appendUpload/finalizeUpload/getUploadStatus`, then `client.posts.create({ media })` | Streaming upload, file-signature/size checks, account-bound IDs, media-only post, draft reload, and fixture publishing are automated | Reconnect for `media.write`; verify one image, GIF, and video against the real account |
| Single post lookup | `client.posts.getById` | SDK call compile-tested; URL/ID parsing and explicit-access policy tested | One public, one deleted, one protected post required |
| Batch context lookup | `client.posts.getByIds` | 100-ID cap and normalized bundle implemented | Verify expansions/partial errors |
| Mentions reconciliation | `client.users.getMentions` | SDK method compile-tested; newest-only initial/incremental sync, explicit `untilId` history pulls, and the default 30-day boundary are fixture-tested | Verify `sinceId`, `untilId`, pagination, 429, and credit failures |
| Activity subscription | `client.activity.getSubscriptions/createSubscription` | Transport call implemented; XDK auth-label and event-union workarounds are isolated in the adapter | **Required:** XDK 0.5.0 labels these calls `BearerToken` and omits `post.mention.create` from its generated union; confirm the user OAuth token and documented event are accepted live |
| Persistent activity stream | `client.activity.stream({ requestOptions: { raw: true, signal } })` | Abortable NDJSON reader, post/event deduplication, reconnect, and reconciliation trigger implemented | Verify heartbeat, disconnect, auth, and event payload shape |

## Live spike procedure

Use a dedicated test account and sanitized fixtures. Do not commit tokens, OAuth codes, full post bodies, or account identifiers.

1. Configure an exact HTTPS callback and `WOX_X_MODE=real`.
2. Connect, restart the server, and verify unattended token refresh.
3. Fetch the connected account and one explicit post.
4. Create and delete a test post, then repeat with an image attachment after confirming `media.write` was granted.
5. Fetch the newest mention page, repeat with `sinceId` (including new-only pagination), then explicitly pull one older page with `untilId`.
6. Reply once to an interaction that summoned the account.
7. Attempt one arbitrary unsummoned reply and record the sanitized status/error type.
8. Create the mention activity subscription and record whether both generated-SDK gaps (the auth label and event union) are accepted by the service.
9. Hold the stream through a heartbeat, force a disconnect, and verify reconciliation repairs the gap.
10. Replace fixture payloads only with structurally representative, fully anonymized data.

The X Developer Console is authoritative for access level, credits, and current pricing.
