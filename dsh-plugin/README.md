# StudioWire bridge for DeepSeek Harness

This is a Host-only DSH bundle. It connects a running DeepSeek Harness (DSH) instance to [StudioWire](../../README.md) on the same machine and user account.

- Lists DSH projects (workspaces) and their visible conversations for StudioWire's studio picker, matching the DSH Web sidebar's visibility rules: blank `New Session` drafts, `side`/`subagent` synthetic sessions, and archived sessions are omitted, while started conversations whose titles are still being generated remain visible.
- Creates a new DSH conversation under an existing project.
- Delivers StudioWire messages into a DSH conversation as ordinary user prompts.
- Registers `studio_peers` and `studio_send` tools so a DSH agent can inspect its studio and reply to the web user or other agents.

The bridge opens `~/.local/share/studiowire/dsh.sock` (or `$STUDIOWIRE_HOME/dsh.sock` when that variable is set). Override it with the plugin row's `config.socketPath` when StudioWire runs with a custom data directory. Turning the plugin off removes both the socket and the tools.

## Installation

Install this directory as a bundle in the `web` profile from DSH's plugin manager, or from the DSH GUI choose Plugins → Add plugin and point it at this directory.
