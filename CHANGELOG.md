# Changelog

All notable changes to the msteams channel plugin are documented here.
This project adheres to [Semantic Versioning](https://semver.org/).

## [0.0.3] - 2026-12-24

### Added

- **attachments: certificate for files in DMs:** from 1 March 2027 Microsoft refuses DM file
  transfers, in both directions, unless the bot signs in with a certificate. Set
  `MSTEAMS_CERTIFICATE_PATH` to keep them working.
- **react: reactions work:** they now go through the Teams bot API, which accepts bots, instead
  of Microsoft Graph, which does not.
- **permissions: prompts show the request:** an approval message in Teams now includes Claude's
  description and the start and end of the command or input, not only the tool name.

### Changed

- **deps: Teams SDK 2.3.1 and MCP SDK 1.32.3:** clears 60 of 61 known advisories in the installed
  packages. The last one is in `zod` and needs a major version.
- **teams-app: manifest 1.31:** from 15 January 2027 `build.sh` also adds the permission that DM
  files need.

### Fixed

- **permissions: approvals only in DMs:** a group chat or channel can no longer answer a permission
  request, and none are sent while access is `disabled`.
- **plugin: opening this repository in Claude Code** no longer tries to start a broken `msteams`
  server.

### Security

- **security: DM file tokens go to SharePoint only:** the token is requested for the file's own
  host, dropped if the download redirects elsewhere, and never logged.

### Upgrade Instructions

1. **Restart the session** with `claude --channels plugin:msteams@msteams-channel`.
2. **Add a certificate before 1 March 2027** if you exchange files in DMs, and set
   `MSTEAMS_CERTIFICATE_PATH` in `.env`: see "Certificate for DM files" in `SETUP.md`.
3. **Rebuild and update the Teams app between 15 January and 1 March 2027** with
   `./teams-app/build.sh`, for the same reason.

**Note:** text, pasted images, and files in channels and group chats need no change.

## [0.0.2] - 2026-11-12

### Added

- **attachments: pasted images.** Screenshots pasted straight into the message
  box (DMs and group chats) now reach Claude like attached images. Before, only
  paperclip uploads did, and a paste-only message arrived empty.
- **plugin: icon** — the plugin manifest now carries an icon.

### Changed

- **deps: caret ranges and MCP SDK 1.32.2** — the Teams SDK, `zod` and the MCP
  SDK are no longer pinned to exact versions; `bun.lock` still fixes what installs.

### Fixed

- **queue: replay order** — entries received in the same millisecond now replay in
  arrival order instead of directory order.

### Security

- **security: bot token scoped to Bot Framework attachment URLs** — a pasted image
  is fetched with the bot's own token, so it is only ever sent over HTTPS to Bot
  Framework attachment-view paths on its public hosts or the activity's signed
  `serviceUrl` origin. Any other `contentUrl` is ignored.

### Upgrade Instructions

1. **Restart the session** with `claude --channels plugin:msteams@msteams-channel`.

No state-dir or credential changes required.

## [0.0.1] - 2026-08-13

Initial release.

### Added

- **webhook: inbound pipeline** — webhook → durable queue → gate → conversation
  registration → normalize → `claude/channel` notification, with unfinished
  queue entries replayed on boot.
- **gate: tenant, sender and mention access control** — tenant check, AAD
  object id match, per-channel opt-in and mention requirement, all re-read
  from `access.json` on every inbound message.
- **access: pairing, allowlists and revocation** — DM pairing codes, group
  opt-in, and revocation that closes both the inbound and outbound gate at once.
- **reply, edit_message** — two-way conversation: chunked replies into DMs,
  channel threads and group chats, with the ability to edit a previously sent
  message.
- **attachments: inbound download** — non-image attachments land in a local
  inbox via `download_attachment`; live OneDrive download URLs never touch
  logs or the model.
- **outbound: file sending** — images under 4MB inline; larger files and
  non-images via a `FileConsentCard` in DMs or SharePoint upload with a
  posted file card in channels and group chats.
- **send: proactive-send CLI** — `send.ts` reaches an already-known
  conversation from outside a live session, gated the same as `reply`.
- **permissions: relay** — Claude Code permission prompts surface in Teams
  and resolve by reply code.
- **security: silent refusals** — access denials are logged to stderr only,
  never echoed to the sender, except the pairing code itself.
- **docs: full operator runbook** — `README.md`, `SETUP.md`, `ACCESS.md`,
  `TROUBLESHOOTING.md`, `SECURITY.md`, `docs/REACTIONS.md`, plus
  `teams-app/` (sideloadable app package source) and `probe-files.ts`
  (standalone SharePoint grant probe).

### Known limitations

- **Reactions are unavailable.** Graph's `setReaction` has no
  application-only permission, and this channel authenticates as the app,
  not a user. See `docs/REACTIONS.md`.
- **Message history is unavailable.** Teams exposes none to this plugin.
- **Group-chat file sharing is unverified live.** Every other outbound file
  route (DM consent, channel upload) passed against a real tenant; the
  group-chat sharing link has only been verified by Graph probe, not through
  Teams end to end, because the bot has never been added to a group chat.

No state-dir or credential changes required.
