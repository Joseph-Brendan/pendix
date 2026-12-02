import * as vscode from "vscode"
import { BRAND_COLOURS } from "../../../packages/shared/src/brand"
import { DEFAULT_PENDIX_WEB_URL, PENDIX_DOMAIN } from "../../../packages/shared/src/urls"
import { PendixCli } from "./cli"
import { SidebarProvider } from "./sidebar"
import type { ExtensionState, NoticeState, PendixApi, SidebarModel } from "./types"

const TERMINAL_NAME = "Pendix"
const INSTALL_TERMINAL_NAME = "Pendix install"
const DASHBOARD_URL = DEFAULT_PENDIX_WEB_URL
const INSTALL_URL = `https://${PENDIX_DOMAIN}`
const STATUS_DOT = "$(circle-filled)"

let statusBar: vscode.StatusBarItem | undefined
let pollTimer: NodeJS.Timeout | undefined
let scoreTimer: NodeJS.Timeout | undefined

export async function activate(context: vscode.ExtensionContext): Promise<PendixApi> {
  const cli = new PendixCli(() => {
    const configured = vscode.workspace.getConfiguration("pendix").get<string>("cliPath", "pendix")
    return configured.trim() || "pendix"
  })

  let lastNotice: NoticeState | null = null
  let lastPromptReference: string | null = null
  let lastTerminalCommand: string | null = null
  let baseStatusText = `${STATUS_DOT} Pendix`
  let baseStatusTooltip = "Open Pendix"
  let hasBaseline = false
  const lastScores = new Map<string, number | null>()

  const sidebar = new SidebarProvider(() => {
    void refresh()
  })

  const statusItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100)
  statusItem.command = "pendix.open"
  statusItem.color = BRAND_COLOURS.hotOrange
  statusItem.text = `${STATUS_DOT} Pendix · checking`
  statusItem.tooltip = "Pendix is checking your account."
  statusItem.show()
  statusBar = statusItem

  const provider = vscode.window.registerWebviewViewProvider("pendix.sidebar", sidebar, {
    webviewOptions: { retainContextWhenHidden: true },
  })

  function applyStatus(text: string, tooltip: string): void {
    statusItem.text = text
    statusItem.tooltip = tooltip
  }

  function setBaseStatus(text: string, tooltip: string): void {
    baseStatusText = text
    baseStatusTooltip = tooltip
    applyStatus(text, tooltip)
  }

  function scoreSeconds(): number {
    const value = vscode.workspace.getConfiguration("pendix").get<number>("scoreDisplaySeconds", 10)
    return Math.min(60, Math.max(1, Number.isFinite(value) ? value : 10))
  }

  function flashScore(score: number, plan: string): void {
    if (scoreTimer) clearTimeout(scoreTimer)
    applyStatus(`${STATUS_DOT} Pendix · ${plan} · ${score}/10`, `New score: ${score}/10`)
    scoreTimer = setTimeout(() => {
      scoreTimer = undefined
      applyStatus(baseStatusText, baseStatusTooltip)
    }, scoreSeconds() * 1000)
  }

  async function refresh(): Promise<void> {
    if (!(await cli.isAvailable())) {
      sidebar.update({
        available: false,
        signedIn: false,
        displayName: null,
        plan: null,
        credits: null,
        sessions: [],
      })
      setBaseStatus(`${STATUS_DOT} Pendix · install`, "Install the Pendix CLI to get started.")
      return
    }

    const [whoami, sessions] = await Promise.all([cli.whoami(), cli.sessions()])
    const signedIn = whoami?.signed_in === true
    const model: SidebarModel = {
      available: true,
      signedIn,
      displayName: whoami?.display_name ?? null,
      plan: whoami?.plan ?? null,
      credits: whoami?.credits ?? null,
      sessions: sessions.slice(0, 5),
    }
    sidebar.update(model)

    if (!signedIn) {
      setBaseStatus(`${STATUS_DOT} Pendix · sign in`, whoami?.message ?? "Open Pendix to sign in.")
      return
    }

    const plan = whoami?.plan ?? "free"
    const credits = whoami?.credits ?? 0
    setBaseStatus(
      `${STATUS_DOT} Pendix · ${plan}`,
      `Pendix ${plan} plan. ${credits} ${credits === 1 ? "credit" : "credits"}.`,
    )

    const fresh = hasBaseline
      ? sessions.find(
          (session) =>
            session.status === "graded" &&
            session.score !== null &&
            lastScores.get(session.id) !== session.score,
        )
      : undefined
    for (const session of sessions) lastScores.set(session.id, session.score)
    hasBaseline = true
    if (fresh?.score !== null && fresh?.score !== undefined) flashScore(fresh.score, plan)
  }

  function findTerminal(): vscode.Terminal | undefined {
    return vscode.window.terminals.find((terminal) => terminal.name === TERMINAL_NAME)
  }

  function terminalOptions(name: string): vscode.TerminalOptions {
    const folder = vscode.workspace.workspaceFolders?.[0]
    return {
      name,
      cwd: folder?.uri,
      iconPath: vscode.Uri.file(context.asAbsolutePath("images/icon.png")),
      location: {
        viewColumn: vscode.ViewColumn.Beside,
        preserveFocus: false,
      },
    }
  }

  function ensureTerminal(): vscode.Terminal {
    const existing = findTerminal()
    if (existing) return existing
    const terminal = vscode.window.createTerminal(terminalOptions(TERMINAL_NAME))
    terminal.show()
    terminal.sendText("pendix")
    lastTerminalCommand = "pendix"
    return terminal
  }

  function showInstallNotice(): void {
    lastNotice = {
      message: "Pendix is not installed.",
      actions: ["Install with npm", "Other ways"],
    }
    void vscode.window
      .showWarningMessage(
        "Pendix is not installed. Install it to open a Pendix terminal.",
        "Install with npm",
        "Other ways",
      )
      .then((choice) => {
        if (choice === "Install with npm") void vscode.commands.executeCommand("pendix.install")
        if (choice === "Other ways") void vscode.commands.executeCommand("pendix.installOtherWays")
      })
  }

  function fileReference(): string | undefined {
    const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors[0]
    if (!editor) return undefined
    const folder = vscode.workspace.getWorkspaceFolder(editor.document.uri)
    if (!folder) return undefined
    const relative = vscode.workspace.asRelativePath(editor.document.uri, false)
    const selection = editor.selection
    if (selection.isEmpty) return `@${relative}`
    const start = selection.start.line + 1
    const end = selection.end.line + 1
    return start === end ? `@${relative}#${start}` : `@${relative}#${start}-${end}`
  }

  const commands: vscode.Disposable[] = [
    vscode.commands.registerCommand("pendix.open", async () => {
      if (!(await cli.isAvailable())) {
        showInstallNotice()
        return
      }
      const terminal = ensureTerminal()
      terminal.show()
    }),
    vscode.commands.registerCommand("pendix.addFileToPrompt", async () => {
      if (!(await cli.isAvailable())) {
        showInstallNotice()
        return
      }
      const reference = fileReference()
      if (!reference) {
        void vscode.window.showInformationMessage("Open a file in the workspace first.")
        return
      }
      const terminal = ensureTerminal()
      terminal.sendText(reference, false)
      terminal.show()
      lastPromptReference = reference
    }),
    vscode.commands.registerCommand("pendix.openDashboard", async () => {
      await vscode.env.openExternal(vscode.Uri.parse(DASHBOARD_URL))
    }),
    vscode.commands.registerCommand("pendix.install", () => {
      const terminal = vscode.window.createTerminal(terminalOptions(INSTALL_TERMINAL_NAME))
      terminal.show()
      terminal.sendText("npm i -g pendix")
      lastTerminalCommand = "npm i -g pendix"
    }),
    vscode.commands.registerCommand("pendix.installOtherWays", async () => {
      await vscode.env.openExternal(vscode.Uri.parse(INSTALL_URL))
    }),
    vscode.commands.registerCommand("pendix.refresh", () => refresh()),
  ]

  context.subscriptions.push(statusItem, provider, ...commands)

  await refresh()
  pollTimer = setInterval(() => {
    void refresh()
  }, 30_000)
  pollTimer.unref?.()

  return {
    getState(): ExtensionState {
      return {
        statusBarText: statusBar?.text ?? "",
        statusBarTooltip:
          typeof statusBar?.tooltip === "string"
            ? statusBar.tooltip
            : (statusBar?.tooltip?.value ?? ""),
        statusBarColor: typeof statusBar?.color === "string" ? statusBar.color : undefined,
        sidebar: sidebar.getModel(),
        sidebarHtml: sidebar.getHtml(),
        lastNotice,
        lastPromptReference,
        lastTerminalCommand,
      }
    },
    refresh,
  }
}

export function deactivate(): void {
  if (pollTimer) clearInterval(pollTimer)
  if (scoreTimer) clearTimeout(scoreTimer)
  statusBar?.dispose()
  pollTimer = undefined
  scoreTimer = undefined
  statusBar = undefined
}
