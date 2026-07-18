# wox

Wox is a single-operator, installable X client built around a hard constraint: it can write, show interactions addressed to the connected account, and open one explicitly requested post, but it cannot fetch a home feed, profile timeline, or search results.

The repository implements the product in [`implementation-plan.md`](./implementation-plan.md): a React/Vite PWA, a Fastify API, SQLite persistence, PIN sessions, encrypted OAuth tokens, the official X TypeScript SDK behind a narrow gateway, hybrid mention reconciliation/activity streaming, and fixture-backed tests.

## Try it locally

Requirements: Node 20.19 or newer (Node 22 is used in production), pnpm 10, and a 32-byte encryption key.

```sh
cp .env.example .env
openssl rand -base64 32
```

Paste that generated value into `WOX_TOKEN_KEY` in `.env`, then:

```sh
chmod 600 .env
pnpm install
pnpm setup-pin
pnpm dev
```

Open `http://127.0.0.1:5173`. Real OAuth is the default. Before connecting, set `X_CLIENT_ID` and register the exact `X_REDIRECT_URI` from `.env` in the X Developer Console. For a deterministic offline demo, explicitly set `WOX_X_MODE=fixture`; that mode never contacts X.

For a non-interactive initial PIN setup, provide `WOX_NEW_PIN` only to the setup process. Avoid putting a real PIN into shell history.

## Connect a real X account

Create an OAuth 2.0 application in the X Developer Console and configure:

```dotenv
NODE_ENV=production
WOX_X_MODE=real
WOX_PUBLIC_ORIGIN=https://your-exact-origin.example
X_CLIENT_ID=...
X_CLIENT_SECRET=...
X_REDIRECT_URI=https://your-exact-origin.example/api/x/connect/callback
```

The requested scopes are `tweet.read users.read tweet.write media.write offline.access`. Public OAuth clients can omit `X_CLIENT_SECRET`; confidential clients should set it. The callback URI must match the Developer Console exactly. Accounts connected before media support was added must reconnect once to grant `media.write`.

The composer accepts up to four JPG/PNG/WebP images, one GIF, or one MP4/WebM/QuickTime video. Attachments remain in the browser draft until Post is pressed, then the API streams them through X's chunked media upload flow. Media-only posts and eligible replies are supported.

Wox is intentionally locked to self-serve access. A pasted post remains viewable, but its composer is disabled unless it mentioned the connected account or quoted one of its posts. Inbox interactions remain replyable. There is no Enterprise policy override.

The compile/fixture capability matrix and the remaining live-account checks are recorded in [`docs/x-capability-matrix.md`](./docs/x-capability-matrix.md).

## Commands

```sh
pnpm typecheck            # TypeScript across every workspace
pnpm test                 # Unit, integration, architecture, and UI utility tests
pnpm build                # Contracts, PWA, and API production bundles
pnpm check                # All of the above
pnpm db:migrate           # Explicit migration run (startup also migrates)
pnpm backup ./backups     # SQLite online backup
pnpm restore FILE --confirm  # Restore while wox is stopped
```

## Install on a Linux server

On a glibc-based x64 or arm64 Linux machine, run:

```sh
curl -fsSL https://raw.githubusercontent.com/nick1udwig/wox/master/install.sh | bash
```

The installer:

- downloads and verifies a current Node 22 runtime, builds the pinned wox dependencies, and keeps that runtime private to wox;
- installs wox under `~/.local/share/wox` with a `~/.local/bin/wox` command, without asking for sudo;
- offers to enable wox and its daily SQLite backup as systemd user units (`systemctl --user`), also without sudo;
- prompts for the initial wox PIN without putting it in shell history;
- listens on `0.0.0.0:3000`, including any existing Tailscale network interface; and
- preserves a usable foreground `wox` command if systemd is declined or the user service manager is unavailable.

The installer adds `~/.local/bin` to `~/.profile` when needed. Run `wox help` for PIN setup, backup, restore, status, logs, and service commands. A systemd user service starts with the user's service manager. On servers where it must start before login and remain running after logout, an administrator may also need to enable lingering with `sudo loginctl enable-linger <user>`; the installer reports this but never requests sudo itself.

For unattended or local testing, installer choices can be set explicitly:

```sh
curl -fsSL https://raw.githubusercontent.com/nick1udwig/wox/master/install.sh \
  | WOX_INSTALL_MODE=user WOX_USER_SERVICE=no \
    WOX_PUBLIC_ORIGIN=http://wox-host:3000 \
    WOX_NONINTERACTIVE=1 bash
```

For an explicitly privileged, machine-wide service under a dedicated `wox` account, run the installer as root with `WOX_INSTALL_MODE=systemd`. That mode keeps releases in `/opt/wox`, configuration in `/etc/wox/wox.env`, the database/backups in `/var/lib/wox`, and the command in `/usr/local/bin`. A non-root request for this mode uses only already-authorized, non-interactive sudo; otherwise it falls back to the user-local install instead of aborting or prompting for a password.

Existing configuration and data are preserved on reinstall. Add `X_CLIENT_ID` and, for a confidential OAuth client, `X_CLIENT_SECRET` to the config; register the callback URL printed by the installer; then run `wox restart` for a managed service (or stop and rerun the foreground process).

The application listens on `0.0.0.0:3000`. If the server is already connected to a tailnet, open `http://<tailnet-ip>:3000` or `http://<magicdns-name>:3000` from another tailnet device. Wox does not install, configure, or proxy Tailscale. Because this also exposes port 3000 on other host interfaces allowed by the firewall, keep those networks private.

## Other production paths

To build and run directly from a source checkout:

```sh
pnpm build
NODE_ENV=production pnpm --filter @wox/api start
```

Or build the container:

```sh
docker compose -f docker/compose.yml up --build -d
```

Compose also publishes port 3000 on all host interfaces. [`docker/tailnet-access.md`](./docker/tailnet-access.md) describes direct tailnet access; [`docker/wox-user.service`](./docker/wox-user.service) and [`docker/wox.service`](./docker/wox.service) are the user and system service templates installed by the script.

Back up SQLite daily. A restore replaces the database and must be run while the server is stopped. `WOX_TOKEN_KEY` is not stored in SQLite, so back it up separately: losing it makes persisted X tokens undecryptable.

Managed installs enable the matching backup service and [`docker/wox-backup.timer`](./docker/wox-backup.timer) automatically. Container installs can invoke the same online backup inside the running service:

```sh
docker compose -f docker/compose.yml exec wox node dist/scripts/backup.js /data/backups
```

The Compose service rotates JSON logs at 10 MB with three retained files; systemd deployments use journald’s configured retention.

## Security model

- Tailnet or equivalent private-network membership is the primary network boundary.
- The local PIN is Argon2id-hashed and unlock failures are rate-limited with increasing delay.
- Browser sessions are opaque cookies; only SHA-256 token hashes are stored.
- X access/refresh tokens and PKCE verifiers use AES-256-GCM with purpose-bound associated data.
- OAuth state is hashed and tied to the unlocked local session.
- Mutations reject cross-site origins; production cookies are `HttpOnly`, `Secure`, and `SameSite=Lax`.
- API responses use `no-store`; the service worker caches only the application shell and static assets.
- Logs and diagnostics exclude PINs, OAuth codes, tokens, and post bodies.
- A CI architecture test rejects feed/search/profile-timeline SDK calls.

Explicit post lookups receive a time-limited `explicit-lookup` access reason. Context is limited to direct parents (maximum four) and a directly quoted post. Reply-target tokens bind an eligible explicit lookup to its unlocked session and expire after 15 minutes.

## Repository layout

```text
apps/web              React/Vite PWA
apps/api              Fastify API, domain services, X gateway, worker
packages/contracts    Shared Zod schemas and TypeScript contracts
packages/ui           Small shared UI primitives
packages/config       Shared TypeScript configuration package
migrations            SQLite schema migrations
docker                Compose, systemd, and Tailscale deployment notes
```
