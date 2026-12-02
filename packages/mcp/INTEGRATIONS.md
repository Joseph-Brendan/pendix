# Claude Code and Codex integrations

Docs reviewed on 2026-12-02.

| Source | URL | Date shown |
| --- | --- | --- |
| Claude Code hooks reference | https://code.claude.com/docs/en/hooks.md | Last-Modified 2026-12-02 14:40 GMT |
| Claude Code MCP reference | https://code.claude.com/docs/en/mcp.md | Last-Modified 2026-12-02 14:40 GMT |
| Claude Code settings reference | https://code.claude.com/docs/en/settings.md | No Last-Modified header, fetched 2026-12-02 |
| Codex MCP reference | https://developers.openai.com/codex/extend/mcp | No Last-Modified header, fetched 2026-12-02 |
| Codex hooks reference | https://developers.openai.com/codex/hooks.md | No Last-Modified header, fetched 2026-12-02 |
| Codex AGENTS.md reference | https://developers.openai.com/codex/agent-configuration/agents-md | No Last-Modified header, fetched 2026-12-02 |

## Claude Code findings

### Hooks

- User hooks live in `~/.claude/settings.json`. Project hooks live in `.claude/settings.json` or `.claude/settings.local.json`. When `CLAUDE_CONFIG_DIR` is set, Claude Code uses that directory instead of `~/.claude`.
- The three events Pendix uses are `UserPromptSubmit`, `Stop`, and `SessionEnd`.
- Every command hook receives one JSON object on stdin. Common fields are `session_id`, `prompt_id`, `transcript_path`, `cwd`, `permission_mode`, and `hook_event_name`.
- `UserPromptSubmit` adds `prompt`. Pasted text is expanded in place.
- `Stop` adds `stop_hook_active`, `last_assistant_message`, `background_tasks`, and `session_crons`. The docs warn that `transcript_path` may lag the current turn, so `last_assistant_message` is the safer source for final assistant text.
- `SessionEnd` adds `reason`, which is one of `clear`, `resume`, `logout`, `prompt_input_exit`, or `other`.
- Hooks are configured as event, matcher group, then handler. A command handler uses `{"type":"command","command":"..."}` and can set `timeout` in seconds. `SessionEnd` has a 1.5 second default budget.

### MCP servers

- User-scoped MCP servers are stored in `~/.claude.json`. Project-scoped servers are stored in `.mcp.json`.
- The documented user-scope command is `claude mcp add --transport stdio --scope user pendix -- pendix mcp`.
- A stdio server entry is `{"command":"pendix","args":["mcp"]}`. Claude Code accepts an explicit `"type":"stdio"` as well.
- Claude Code does not use `~/.claude/settings.json` for MCP server definitions. Pendix backs up both `~/.claude/settings.json` and `~/.claude.json`, and restores both on disconnect.

## Codex findings

### MCP servers

- Codex stores user MCP configuration in `~/.codex/config.toml`, or the directory named by `CODEX_HOME`.
- A stdio server is a `[mcp_servers.<name>]` table with `command` and optional `args`.
- Pendix writes:

```toml
[mcp_servers.pendix]
command = "pendix"
args = ["mcp"]
```

### Hooks

Codex currently supports hooks. They can live in `~/.codex/hooks.json` or inline under `[hooks]` in `~/.codex/config.toml`. User hooks load from `$CODEX_HOME/hooks.json`, which is `~/.codex/hooks.json` when `CODEX_HOME` is unset.

- Hooks are enabled by default. `[features] hooks = false` disables them. `features.codex_hooks` is a deprecated alias.
- Codex supports the same three events Pendix needs: `UserPromptSubmit`, `Stop`, and `SessionEnd`.
- Command hooks receive JSON on stdin with common fields `session_id`, `transcript_path`, `cwd`, `hook_event_name`, and `model`.
- `UserPromptSubmit` adds `prompt` and `turn_id`.
- `Stop` adds `turn_id`, `stop_hook_active`, and `last_assistant_message`.
- `SessionEnd` adds `reason`, currently always `other`.
- Codex requires the user to review and trust non-managed hooks in `/hooks` before they run.

### Fallback when hooks are off

If `[features] hooks = false` is set, or `PENDIX_CODEX_HOOKS=0`, Pendix does not write hooks. It writes an instructions block to the global Codex instructions file instead. Codex reads `$CODEX_HOME/AGENTS.override.md` first if it exists, otherwise `$CODEX_HOME/AGENTS.md`.

The block asks Codex to call `pendix_start_session`, `pendix_log_prompt` with each user message word for word, and `pendix_end_session` at the end. The connect output and the block both say this is less reliable than hooks.

## Pendix behavior

- `pendix hook claude-code` and `pendix hook codex` read one hook JSON object from stdin. The foreground process writes a private spool file and starts a detached background process, so the editor is not blocked.
- The background process records `start`, `prompt`, `turn`, and `end` entries. `Stop` reads the transcript only to count tools and paths and to detect tool errors. It never stores file contents.
- Subscribers with grading consent are graded automatically at `SessionEnd`.
- Credit users are graded at `SessionEnd` only when `always_grade_claude_code` or `always_grade_codex` is true in the Pendix recorder settings (`~/.local/share/pendix/recorder-state.json` on Linux). Hooks cannot ask questions.
- Claude Code sessions upload with source `claude-code`. Codex sessions upload with source `codex`. The dashboard shows a `Claude Code` or `Codex` tag.
- `pendix connect claude-code` adds the three hooks to `~/.claude/settings.json` and registers the user-scope MCP server in `~/.claude.json`.
- `pendix connect codex` adds `mcp_servers.pendix` to `~/.codex/config.toml` and either writes `~/.codex/hooks.json` or the global instructions fallback.
- Connect and disconnect use adjacent `.pendix-backup` files and an `.pendix-backup.absent` marker. Disconnect restores the original bytes, or removes files that did not exist before connect.
- Connect is idempotent. Running it twice does not add a second hook, MCP server or instructions block.
- Teach mode only works inside Pendix itself. Claude Code and Codex sessions are recorded for grading, but they do not provide Pendix teach mode.
