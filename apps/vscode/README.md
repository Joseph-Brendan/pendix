# Pendix for VS Code, Cursor and Antigravity

This extension runs the installed Pendix CLI in an editor terminal and shows your plan, credits and recent session scores in the sidebar. It never stores your sign-in token. The CLI handles sign-in and keeps the token.

## Requirements

Install the Pendix CLI first. See https://pendix.dev.

The extension supports VS Code 1.94 and later. Current Cursor and Antigravity builds support this engine. The verified builds are Cursor 1.7.40 with VS Code API 1.99.3 and Antigravity IDE 1.107.0.

## Commands

- **Pendix: Open** opens a terminal in the workspace and runs `pendix`, or focuses the existing Pendix terminal. Default shortcut: `Cmd+Escape` on macOS, `Ctrl+Escape` elsewhere. Change it in **Keyboard Shortcuts** by searching for `pendix.open`.
- **Pendix: Add file to prompt** sends the current file path and selected line range to the Pendix terminal, for example `@src/app.ts#12-18`.
- **Pendix: Open dashboard** opens https://app.pendix.dev.
- **Pendix: Install with npm** runs `npm i -g pendix` in a terminal.
- **Pendix: Other ways to install** opens https://pendix.dev.

If `pendix` is missing, **Pendix: Open** offers the npm install and the other install options.

## Sidebar and status bar

The status bar shows an orange dot, the Pendix name and your plan. When a session has a new grade, the score replaces the plan for 10 seconds by default.

The sidebar shows your plan or credits and the last 5 sessions with their scores. Data comes from `pendix whoami --json` and `pendix sessions --json`. The buttons open the dashboard and the Pendix terminal.

## Settings

- `pendix.cliPath`: path to the Pendix CLI. Defaults to `pendix` on PATH.
- `pendix.scoreDisplaySeconds`: how long a new score stays in the status bar. Default 10.

## Development

```bash
bun install
bun run test
npx vsce package
```
