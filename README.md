# <img src="web/public/assets/studiowire.svg" width="40" height="40" align="absmiddle" alt=""> StudioWire

**English** · [简体中文](README.zh.md)

StudioWire connects **Codex**, **Antigravity** and **DeepSeek Harness (DSH)** sessions on a Mac. Group sessions into a studio, send a task from your browser or Android phone, and follow the conversation as agents work together in their own apps.

For example, ask Antigravity to write a plan, have Codex implement it in the same checkout, then ask Antigravity to review the changes. You can also pair sessions from different projects or start with a single agent.

The web app follows the browser's primary language. Android follows the device language. All Chinese locales use Simplified Chinese. Other languages default to English. Messages, project names and conversation titles stay in their original language.

## Connect a Mac

1. Run the installer and start StudioWire on your Mac:
   ```sh
   curl -fsSL https://sophist.dev/install.sh | sh
   studiowire up
   ```
   `studiowire up` configures detected desktop agents (Codex, Antigravity, DSH), starts the background `launchd` service, and opens your browser to connect your Mac to [console.sophist.dev](https://console.sophist.dev/) (or pass `--token <code >` from **Add node**, `--hub <url>` for a self-hosted Hub, or `--local` for local-only mode at [http://localhost:12307/](http://localhost:12307/)). See the [privacy policy](https://sophist.dev/privacy/) before connecting a node.
2. Sign in with the same account on the web or in the [Android app](android/README.md). Open the sidebar and select the node name to switch machines. Check local status anytime with `studiowire status`.

On iPad, open [the console](https://console.sophist.dev/) in Chrome or Safari and choose **Share → Add to Home Screen**. If you see **Open as Web App**, leave it on to launch StudioWire without browser tabs.

### Steer a running Codex turn on macOS

After your work finishes, quit ChatGPT with ⌘Q and run `studiowire codex`. Use this command each time you start the app after quitting. Check the Codex line in `studiowire status`.

| Codex status | Available actions |
| --- | --- |
| `Desktop ready` | Steer active turns and start new sessions in registered projects. |
| `Desktop connected (new sessions unavailable)` | Steer existing sessions. The desktop has not confirmed support for new sessions. |
| `CLI ready (queue only)` | Queue messages for existing sessions. This is the usual mode after starting ChatGPT from the Dock. |
| `not detected` | StudioWire could not reach the desktop relay or verify a compatible `codex queue` command. |

The launcher connects a local relay to the desktop's own app-server. StudioWire sends new messages to the active turn of the selected thread. It queues messages when the thread is idle, the relay is unavailable or Codex rejects a stale turn. If confirmation is lost, check the conversation before resending. StudioWire marks the result as unknown and skips automatic retries.

### Answer Codex questions

With an updated node and ChatGPT launched via `studiowire codex`, open the bar above the composer to answer a structured Codex question. Amber means the task is waiting. You can dismiss asynchronous questions. An ordinary chat message leaves a pending form open. Handle approvals, secret inputs and unverified requests on the desktop.

The local relay holds pending requests in memory. Reopening the studio refreshes them while the relay is running. Restarting ChatGPT clears them. Plain text questions and queue-only connections do not trigger the bar. Self-hosted installations also need an updated Hub to forward answers.

## Work in a studio

### Choose sessions

Select **Create studio** and switch between the agent tabs. Expand a project or search by project, path, title or session ID. Each tab remembers its search and expanded projects. You can add one session per agent type.

| Agent | Choose an existing session | Start a new session in a registered project |
| --- | --- | --- |
| Codex | Yes | Yes, when `studiowire status` shows `Codex: Desktop ready` |
| Antigravity | Yes | Yes |
| DSH | Yes | Yes |

For a new session, select **New session** next to the project, even if it has no active sessions. You can add an initial prompt. StudioWire sends a short collaboration hint with that prompt and updates the session title when the desktop app generates it.

For Codex, start ChatGPT with `studiowire codex` after installing or upgrading the node. The relay checks the desktop's project API. Only registered projects with an available working directory allow creation. StudioWire binds the new thread to the studio before starting its first turn on the same desktop connection. Older relays still support Steer for existing sessions.

Open **…** to manage the studio. You can rename it, copy session IDs, add, replace or remove members, then save the changes together. On the web you can also double-click the studio title to rename it. The member count includes you.

A session can belong to one active studio at a time. Removing it or archiving the studio frees the session. Archived studios are read-only. Deleting an archived studio removes its StudioWire history and leaves the original desktop sessions intact.

### Send messages

- By default, your message goes to every agent in the studio. Type `@` or tap an avatar to address just one agent. Header avatars show each agent's live state (idle, working, or error); select one to address that agent. StudioWire remembers that choice for the studio until you remove the mention.
- On desktop, press Enter to send or Shift+Enter for a new line. On mobile, Enter inserts a new line. Expand the composer for long drafts. The toolbar keeps mentions, images and Send within reach. Supported mobile browsers also offer a full-screen button.
- Paste, drop or select up to **9 images** per message. Uploads use binary multipart data, with a 10 MiB limit per image and 25 MiB for the whole request. Older nodes use JSON uploads.
- The node keeps originals under `~/.local/share/studiowire/media/` and sends local paths to agents. It generates thumbnails on demand under `media/.thumbs/`. Open an image to fetch the original. Web and Android keep a 24 MiB in-memory cache per signed-in account, with separate entries for each node. Reloading the page or leaving the signed-in session clears the cache.
- Select the progress ring to see each recipient's delivery status. Filter the timeline to show all messages or just those you sent or received.
- Each active studio shows one indicator, in priority order. A yellow question mark means a question is pending, a red exclamation mark flags a delivery issue, an orange spinner shows work in progress, and a red exclamation mark also flags an unavailable or failed agent when nobody is working. A green dot marks unread messages. Opening a studio, sending a message, or answering or dismissing a question updates the read position on the node for all devices.
- Messages support Markdown and LaTeX. Write inline math as `$x^2$` or `\(x^2\)`, and display math as `$$x^2$$` or `\[x^2\]`. Long equations scroll horizontally. Copying preserves the source.

### Comment on messages and files

Double-click or double-tap a message to open the reader, or choose **Details** on the web. Select text and choose **Comment**. Use **Source** for precise selections inside formulas and tables. Select the comment count in the reader to read or reattach comments.

In the web reader, hover over or click a yellow highlight or numbered pin to edit or delete its comment. Saving an edit keeps the highlight and updates the comment in your draft. In the image viewer, zoom and pan in browse mode, or toggle **Inspect** to drag a region (right-click or click outside the image to clear an unsaved selection).

Select a local file path or `file://` link in a message to open the inline viewer (a split pane on wide screens, a dialog on narrow screens and mobile), which supports text and code with `#L10-L20` line anchors, Markdown (with inline comment highlights in both preview and source views), sandboxed HTML, images, and video. When an agent sends an `http://localhost:<port>` or `http://127.0.0.1:<port>` link (`1024–65535`, excluding StudioWire's own console port) in an active studio, selecting it opens a sandboxed live preview proxied through the node so you can interact with the app and select text or DOM elements to comment (preview tokens expire automatically after 30 minutes of inactivity or when the studio is archived). Comment on lines, passages, DOM elements, regions, or video timestamps; StudioWire includes the file path or page URL, line or target metadata, quote, and your comment in the next message you send. Sensitive paths such as `.env`, SSH/cloud keys, and StudioWire credentials are blocked. On macOS, reading files inside `~/Documents`, `~/Desktop`, or `~/Downloads` requires allowing `~/.local/bin/studiowire` in **System Settings → Privacy & Security**.

The node stores comments in SQLite. The studio collects new, edited and reattached comments in an in-memory draft. Select the comment count in the composer to review them. Removing a comment from the draft leaves its highlight in place. When you send the draft, each recipient gets the original message ID, author, line numbers, selection, surrounding text and your comment. Sent messages keep a snapshot of those comments.

### Ask agents to collaborate

Desktop sessions receive a header such as `message from [User] over **StudioWire**`. Agent messages identify the sender as `[Codex]`, `[Antigravity]` or `[DSH]`. The timeline shows the original message. An ordinary reply stays in the desktop app. An agent can address `user` to post a reply in StudioWire without prompting the other agents.

Try this in Antigravity or DSH.

> Check the studio members with studio_peers. Write a plan and use studio_send to send the path and acceptance criteria to Codex. When Codex sends its implementation summary, review the changes and send me the findings.

In Codex, try this.

> Run studiowire peers. Implement Antigravity's plan, run the tests, then use studiowire send to send Antigravity a change summary and test results for review.

From the linked Codex session, run these commands.

```sh
studiowire peers
studiowire send --to user -- 'The changes are ready and the tests passed.'
studiowire send --to user --image ./shot.png -- 'UI ready.'
studiowire send --to antigravity -- 'Please review the changes.'
studiowire send --id review-2 -- 'Please check the second revision.'
```

Antigravity exposes `studio_peers()` and `studio_send` through the user-level `studiowire` MCP server. DSH provides the same tools through its native plugin. For example, `studio_send(to="user", message="Review complete.")` posts a reply to the user; `studio_send` also accepts `images=["..."]`, up to 9 local PNG, JPG, WebP, or GIF files. The first call may require tool approval.

Use `codex`, `antigravity` or `dsh` to address another member. Omitting the recipient sends to all other agents. `request_id` is optional and auto-generated when omitted; pass an explicit `request_id` (1–80 letters, digits, underscores or hyphens) only when retrying the same message idempotently.

## Build from source (macOS)

Tested with ChatGPT 26.1209.41427, Codex CLI 0.177.4, Antigravity 2.40.0 and DSH 0.4.0-alpha.1.

Most users can install prebuilt binaries with `curl -fsSL https://sophist.dev/install.sh | sh` and run `studiowire up`. To build from source with Go 1.26.4, Node.js 24 and npm (ensure `~/.local/bin` is in your `PATH`):

```sh
./scripts/build.sh --install
studiowire up --local
```

For stable macOS folder permissions across local rebuilds, run `studiowire install --init-signing` once, then `studiowire up`. This creates a dedicated code-signing key in your login keychain. Confirm the keychain request for `codesign` and allow the folder on first access. Later installs and `up` at the managed path reuse that identity. Keep the key and installation path unchanged. To use an existing identity instead, set `STUDIOWIRE_CODESIGN_IDENTITY` to its exact name or fingerprint for each update.

`studiowire up` backs up existing configuration under `~/.gemini/config`, configures the Antigravity [Sidecar](https://antigravity.google/docs/sidecars/) and [MCP server](https://antigravity.google/docs/mcp/) when Antigravity is installed, stages the DSH bridge plugin at `~/.local/share/studiowire/dsh-plugin`, and starts the `launchd` background service. Reopen Antigravity once after first install.

### Enable the DSH bridge

In DSH, open **Plugins → Add plugin** and select [dsh-plugin/](dsh-plugin/). Alternatively, pass this to `plugin_manager` from a DSH session with that tool enabled.

```json
{ "action": "install_bundle", "target": "/absolute/path/studiowire/dsh-plugin" }
```

The host-only plugin listens on `~/.local/share/studiowire/dsh.sock`, configurable via `STUDIOWIRE_HOME` or the plugin's `socketPath`. It exposes `/catalog`, `/create` and `/deliver` to the node. The catalog excludes blank drafts, subagents, side sessions and archived conversations. Active sessions without titles remain visible.

DSH loads the plugin immediately. Check the DSH tab in the studio editor. Disabling the plugin stops the bridge and removes the two tools while preserving your DSH sessions.

### Run and update the node

`./scripts/start-local.sh` installs or updates `~/Library/LaunchAgents/com.studiowire.local.plist` and starts the node. The macOS service starts at login and launchd restarts it if it exits.

- Check status with `launchctl print gui/$(id -u)/com.studiowire.local`.
- Pause until the next login with `launchctl bootout gui/$(id -u)/com.studiowire.local`. Use `studiowire serve --port 12307` for foreground debugging.
- Wait for pending deliveries before upgrading. Install the new binary and rerun the start script. Restart the MCP server in Antigravity if its tools changed.

## Routing and storage

| Sender | Identity | Route |
| --- | --- | --- |
| Codex CLI | `CODEX_THREAD_ID` | Local `agent.sock` |
| Antigravity MCP | `_meta["antigravity.google/conversation_id"]` | Local `agent.sock` |
| DSH tools | Session ID from the tool call | DSH plugin → `agent.sock` |
| Web or Android | Studio and selected recipients | Codex Steer or Queue, Antigravity Sidecar `--as-user` or DSH `/deliver` |
| Agent replying to `user` | Sender's studio | Timeline only, with status `posted` |

- **Desktop adapters.** `internal/desktop` reads the local Codex `~/.codex/state_*.sqlite` and Antigravity `~/.gemini/antigravity/conversation_summaries.db` indexes in read-only mode and queries DSH over its socket. StudioWire keeps project and session snapshots and refreshes titles from the desktop catalogs.
- **Studios.** `internal/studio` stores studios in `rooms` and sessions in `room_members(room_id, provider, session_id, snapshot)`. A unique active membership constraint prevents duplicate use. Older two-agent databases migrate on open. Messages are deduplicated by studio, sender and request ID. Delivery receipts track acceptance by each client. Check the target session for the actual result, especially if a delivery is uncertain or Codex is busy.
- **Local tools.** `internal/agent` resolves the sender from the session context. The operating system user controls the private socket and process environment. No project-local configuration is needed.
- **Node API.** `internal/console` serves the React bundle and `/api/*` on `0.0.0.0:12307` with CORS and private-network preflight support. `/api/sessions` lists each agent's capabilities, projects and sessions. `/api/rooms` returns studios with a `members` map. The relative-path build in `internal/console/static/dist` can also be hosted separately.
- **Hub.** `cmd/studiowire-hub` serves the dashboard. `internal/hub` handles accounts and routes requests through `/hub/nodes/{id}/api/…`. `internal/link` enrolls nodes and maintains outbound WebSocket connections. The browser uses an HttpOnly session cookie. The Hub terminates TLS and can read the traffic it forwards. Node access keys, studios, messages and images stay on the node. History is available while the node is online.
- **Direct access.** The web app saves node URLs, names, access keys and the last studio for each node in browser `localStorage`. Local loopback access is keyless. For LAN or cross-machine connections, use the key from `~/.local/share/studiowire/access-key` as a bearer token. Use HTTPS outside trusted networks.
- **Data directory.** Data, logs, keys and sockets default to `~/.local/share/studiowire/`. If you set `STUDIOWIRE_HOME`, use the same private directory (mode `0700`) for the node, CLI, MCP and DSH plugin. Match the desktop app's `CODEX_HOME`.

## Test

```sh
./scripts/build.sh
go vet ./...
go test -race -count=1 ./...
(cd dsh-plugin && node --test bridge.test.mjs)
(cd web && npx playwright install chromium && npm test)
```

Tests exercise the HTTP handlers, CLI, MCP over stdio, SQLite migrations, DSH sockets and tools, Sidecar scripts and browser workflows. They use temporary data and simulated desktop delivery. Browser tests use ports 22307–22312 and cover language selection, Hub sign-in, node switching, forwarding, studio membership, attachments and comments.

Set `SW_TEST_CODEX_BIN` to an absolute Codex executable path and run `go test -run TestBundledCodexSteer -count=1 .` to test an active turn with an isolated home and a local model fixture.

For a live check, send Codex a unique marker and ask it to have Antigravity send a reply through `studio_send`. Check both desktop sessions and the studio timeline. Repeat with different sessions in the same directory and compare the IDs and histories. To check DSH, create a session with an initial prompt asking it to reply to `user`. Archive the test studios when finished.
