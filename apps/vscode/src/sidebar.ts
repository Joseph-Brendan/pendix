import { randomBytes } from "node:crypto"
import * as vscode from "vscode"
import { BRAND_COLOURS } from "../../../packages/shared/src/brand"
import type { SidebarModel } from "./types"

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function sessionScore(session: SidebarModel["sessions"][number]): string {
  if (session.status === "graded" && session.score !== null) return `${session.score}/10`
  return session.status
}

function renderHtml(model: SidebarModel, nonce: string): string {
  const body = !model.available
    ? `<p class="muted">Pendix is not installed. Install the CLI to get started.</p>
       <div class="actions">
         <button data-command="pendix.install">Install with npm</button>
         <button data-command="pendix.installOtherWays" class="secondary">Other ways</button>
       </div>`
    : !model.signedIn
      ? `<p class="muted">Open Pendix to sign in. The CLI keeps your sign-in token.</p>
         <div class="actions">
           <button data-command="pendix.open">Open Pendix</button>
         </div>`
      : `<div class="summary">
           <div><span class="label">Plan</span><strong>${escapeHtml(model.plan ?? "free")}</strong></div>
           <div><span class="label">Credits</span><strong>${model.credits ?? 0}</strong></div>
         </div>
         <h2>Recent sessions</h2>
         ${
           model.sessions.length === 0
             ? `<p class="muted">No sessions yet.</p>`
             : `<ul>${model.sessions
                 .slice(0, 5)
                 .map(
                   (session) => `<li>
                     <div class="project">${escapeHtml(session.project)}</div>
                     <div class="score">${escapeHtml(sessionScore(session))}</div>
                   </li>`,
                 )
                 .join("")}</ul>`
         }
         <div class="actions">
           <button data-command="pendix.open">Open Pendix</button>
           <button data-command="pendix.openDashboard" class="secondary">Dashboard</button>
         </div>`

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <style nonce="${nonce}">
    body {
      margin: 0;
      padding: 14px;
      color: ${BRAND_COLOURS.ink};
      background: ${BRAND_COLOURS.offWhite};
      font-family: var(--vscode-font-family);
      font-size: 13px;
    }
    h2 {
      margin: 18px 0 8px;
      font-size: 12px;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: ${BRAND_COLOURS.muted};
    }
    .summary {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .summary > div {
      background: ${BRAND_COLOURS.white};
      border: 1px solid ${BRAND_COLOURS.line};
      border-radius: 8px;
      padding: 10px;
    }
    .label {
      display: block;
      color: ${BRAND_COLOURS.muted};
      font-size: 11px;
      margin-bottom: 3px;
    }
    ul {
      list-style: none;
      margin: 0;
      padding: 0;
      border: 1px solid ${BRAND_COLOURS.line};
      border-radius: 8px;
      overflow: hidden;
      background: ${BRAND_COLOURS.white};
    }
    li {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 9px 10px;
      border-bottom: 1px solid ${BRAND_COLOURS.line};
    }
    li:last-child { border-bottom: 0; }
    .project { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .score { color: ${BRAND_COLOURS.muted}; white-space: nowrap; }
    .muted { color: ${BRAND_COLOURS.muted}; line-height: 1.45; }
    .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
    button {
      border: 1px solid ${BRAND_COLOURS.hotOrange};
      background: ${BRAND_COLOURS.hotOrange};
      color: ${BRAND_COLOURS.white};
      border-radius: 6px;
      padding: 6px 10px;
      font: inherit;
      cursor: pointer;
    }
    button.secondary {
      background: ${BRAND_COLOURS.white};
      color: ${BRAND_COLOURS.ink};
      border-color: ${BRAND_COLOURS.line};
    }
    button:focus-visible {
      outline: 2px solid ${BRAND_COLOURS.ink};
      outline-offset: 2px;
    }
  </style>
</head>
<body>
  ${body}
  <script nonce="${nonce}">
    const api = acquireVsCodeApi()
    document.addEventListener("click", (event) => {
      if (!(event.target instanceof Element)) return
      const button = event.target.closest("[data-command]")
      if (!button) return
      api.postMessage({ type: "command", command: button.dataset.command })
    })
  </script>
</body>
</html>`
}

export class SidebarProvider implements vscode.WebviewViewProvider {
  private view: vscode.WebviewView | undefined
  private model: SidebarModel | null = null
  private html = renderHtml(
    { available: true, signedIn: false, displayName: null, plan: null, credits: null, sessions: [] },
    randomBytes(16).toString("hex"),
  )

  constructor(private readonly onVisible: () => void) {}

  resolveWebviewView(view: vscode.WebviewView): void {
    this.view = view
    view.webview.options = { enableScripts: true }
    view.webview.onDidReceiveMessage((message: unknown) => {
      if (!message || typeof message !== "object") return
      const command = (message as { command?: unknown }).command
      if (typeof command === "string") void vscode.commands.executeCommand(command)
    })
    view.onDidChangeVisibility(() => {
      if (view.visible) this.onVisible()
    })
    this.render()
  }

  update(model: SidebarModel): void {
    this.model = model
    this.render()
  }

  getModel(): SidebarModel | null {
    return this.model
  }

  getHtml(): string {
    return this.view?.webview.html ?? this.html
  }

  private render(): void {
    if (!this.model) return
    this.html = renderHtml(this.model, randomBytes(16).toString("hex"))
    if (this.view) this.view.webview.html = this.html
  }
}
