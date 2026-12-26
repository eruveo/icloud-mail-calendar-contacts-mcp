# Changelog

## [Unreleased]

### Added

- `read_agenda`: every calendar with its colour and all events between two moments in one answer, without cancelled and declined ones.
- Cloudflare: `/connect`, a page where an app such as Pyllot sends somebody to paste their app-specific password. The app gets a pass that only reads the calendar. The password is tried only after the app says that it sent this person. Set `ICLOUD_MCP_APPS`.
- Cloudflare: a listed person can sign in with their own app-specific password in every request (Basic), so a caller such as Executor keeps it and this server doesn't. Set `ICLOUD_MCP_EMAILS`.
- `list_calendars` tells the colour and the order. Events tell their status, link and video call.
- `executor/`: an Executor app that keeps the password and asks this server.
- `test/stand-in.ts`, a pretend iCloud calendar server for trying things without Apple.

### Fixed

- A daily or weekly event that started more than 500 times ago was missing.
- A single time of a series moved into the asked days from outside them was missing, and so was an invitation to a single time.
- Times without a zone were read as UTC. They now follow the clock of whoever asks.
- Guests invited through iCloud showed an address of Apple's instead of their own.
- On Cloudflare every request is answered by itself: a session lived in one copy of the Worker, and the next request could meet another.
- The password only follows redirects inside icloud.com.
- A refused password is told apart from other errors: the text starts with `ICLOUD_SIGN_IN:`.

## [0.1.0] - 2026-10-01

### Added

- `icloud-mail-calendar-contacts-mcp`, a stdio MCP server for iCloud Mail (IMAP + SMTP), Calendar (CalDAV), and Contacts (CardDAV).
- Hosted Streamable HTTP mode (`/mcp`, `/healthz`) with per-user bearer tokens, AES-256-GCM at rest, owner CLI (`add-user`, `list-users`, `revoke-user`, `rotate-token`), and per-user permission flags.
- Storage: JSON file (Docker/Node), Cloudflare KV, Upstash Redis REST (Vercel).
- Permission model: `ICLOUD_READ_ONLY`, `ICLOUD_ALLOW_SEND`, `ICLOUD_ALLOW_*_WRITE`, `ICLOUD_ALLOW_DELETE`, `ICLOUD_ALLOW_EXPUNGE`.
- Tests mock IMAP, SMTP, DAV, auth, and encryption. No live iCloud account required.
