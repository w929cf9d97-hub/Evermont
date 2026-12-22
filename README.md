# LIFE POINT

LIFE POINT is a Discord.js v14 moderation bot backed by PostgreSQL. It provides server-scoped moderation records, optional cross-server ban enforcement, staff configuration, moderation history, and appeals.

## Features

- Slash commands for bans, unbans, timeouts, kicks, voice disconnects, lookups, history, and appeals.
- Role-based high-command access and server-specific staff ranks.
- Database-backed server settings, moderation cases, global enforcement attempts, appeal decisions, notifications, and audit events.
- Explicit network registration and global ban enforcement. Registration opts into the default network policy; global bans require explicit command confirmation and are applied only to registered participating servers where LIFE POINT is present and has Ban Members permission.
- Ephemeral, administrator-only interactive configuration. Administrative controls recheck the current actor's permissions for every component interaction.
- Render Background Worker deployment and PostgreSQL migrations.

## Requirements

- Node.js 20+
- A Discord application/bot with its token and application ID
- PostgreSQL 13+

Invite the bot with the `bot` and `applications.commands` scopes. Grant only the permissions it needs: View Channels, Send Messages, Embed Links, Connect, Speak, Ban Members, Kick Members, Moderate Members, Move Members, and View Audit Log (optional). Enable the **Server Members** and **Message Content** privileged intents in the Discord Developer Portal. Message Content is required for the `!` prefix commands. Do not grant Administrator to the bot.

## Local setup

```sh
npm ci
cp .env.example .env
```

Set `DISCORD_TOKEN`, `DISCORD_CLIENT_ID`, `DATABASE_URL`, and `NODE_ENV` in `.env`. Never commit `.env`. `DISCORD_BOT_TOKEN`, `BOT_TOKEN`, or `TOKEN` may provide the bot token when `DISCORD_TOKEN` is unavailable, and common PostgreSQL URL variables are accepted for `DATABASE_URL`. `DISCORD_CLIENT_ID` may be omitted; startup can discover the application ID from Discord. Then run:

```sh
npm run migrate
npm run register-commands
npm start
```

Startup verifies PostgreSQL, runs unapplied SQL migrations, registers application commands, and logs in. The worker has no public HTTP health endpoint; Render's worker process status and startup logs are the health mechanism. `npm test` runs the automated tests.

## Render deployment

1. Push the project to a GitHub repository and create a Render Blueprint from `render.yaml`, or create a **Background Worker** with build command `npm ci` and start command `npm start`.
2. Attach a managed PostgreSQL database. Set `DATABASE_URL` to its internal connection string. Set `DISCORD_TOKEN` and `DISCORD_CLIENT_ID` as secret/environment variables. Set `NODE_ENV=production`.
3. Deploy. Database migrations and global slash-command registration run on worker startup. The database must allow TLS connections from Render.
4. Invite the bot to the desired servers. Run `/mod-logs` and `/mod-settings` to configure logging. Use `/high-commands-ranks` and `/staff-ranks` for staff authorization.
5. To participate in global enforcement, a server administrator must use `/global-settings` to explicitly register. Registration opts into the default global ban policy; administrators can disable it separately or unregister at any time. Registration does not install the bot or grant permissions.

The included Blueprint provisions a Render PostgreSQL database. Review the selected plan and region before production deployment. For production, configure database backups and restrict access to Render's private connection string.

## Command guide

`/help` shows the concise slash-command list. Prefix commands include `!help`, `!ping`, `!join`, `!leave`, `!play` with one audio attachment, `!vol [0-500]`, `!pause`, `!resume`, and `!stop`. `!play` streams only a supported audio file uploaded to Discord (25 MB maximum); use only audio you own or are licensed to use. YouTube links are not streamed. Volume above 100% may distort.

Server administrators can configure `!announce-channel #channel` (or clear it with `!announce-channel off`) and post with `!announce <message>`. Announcements go to that channel, never to members' DMs, and mentions are disabled.

Configuration is server-local. Key slash commands:

- `/ban` requires a scope and a `confirm_global` boolean. The latter must be true for global enforcement.
- `/disconnect` explicitly chooses voice disconnect or server kick.
- `/moderation-history` and `/lookup` are staff-only and ephemeral.
- `/appeal` opens a modal. Staff use `/appeals` and `/appeal-review`.
- `/global-settings` enables network participation only after the current server is registered.
- `/command-settings` controls availability; it never grants Discord permissions.

## Data and operational notes

Migrations are in `migrations/`. Moderation actions are recorded before Discord API calls and updated with the actual outcome. Global case records and per-server enforcement attempts are durable and deduplicated by `(case_id, guild_id)`. Missing guilds or permissions are reported as skipped/failed, never as successful enforcement. Failed log delivery is stored separately from action outcome.

The bot stores Discord IDs and moderation explanations as needed to support moderation history and appeals. Restrict database access and define a retention policy appropriate for your community and applicable law. Global bans affect only participating servers; do not treat the network as a substitute for each server's independent moderation judgment or Discord's own enforcement processes.

## Validation

```sh
npm test
npm run check
```

Tests cover configuration validation, authorization, rate limiting, command registration shape, and migration structure. A live Discord application and PostgreSQL instance are required for end-to-end platform/API tests.
