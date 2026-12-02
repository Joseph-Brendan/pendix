import * as assert from "node:assert/strict"
import * as fs from "node:fs"
import * as path from "node:path"
import * as vscode from "vscode"

const EXTENSION_ID = "pendix.pendix"

interface ExtensionState {
  readonly statusBarText: string
  readonly statusBarTooltip: string
  readonly statusBarColor: string | undefined
  readonly sidebar: {
    readonly available: boolean
    readonly signedIn: boolean
    readonly displayName: string | null
    readonly plan: string | null
    readonly credits: number | null
    readonly sessions: readonly {
      readonly id: string
      readonly project: string
      readonly status: string
      readonly score: number | null
    }[]
  } | null
  readonly sidebarHtml: string
  readonly lastNotice: { readonly message: string; readonly actions: readonly string[] } | null
  readonly lastPromptReference: string | null
  readonly lastTerminalCommand: string | null
}

interface ExtensionApi {
  getState(): ExtensionState
  refresh(): Promise<void>
}

const fakeDir = process.env.PENDIX_FAKE_DIR
const fakeLog = process.env.PENDIX_FAKE_LOG

if (!fakeDir || !fakeLog) {
  throw new Error("The fake pendix environment is not configured.")
}

function writeJson(name: string, value: unknown): void {
  fs.writeFileSync(path.join(fakeDir!, name), `${JSON.stringify(value)}\n`)
}

function session(
  id: string,
  project: string,
  score: number | null,
  status: "local" | "uploaded" | "graded" = score === null ? "uploaded" : "graded",
) {
  return {
    id,
    project,
    status,
    score,
    reportEmailed: false,
    time: new Date(Date.now() - Number(id.replace(/\D/g, "") || 0) * 1000).toISOString(),
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  throw new Error("Timed out waiting for the extension state.")
}

async function setConfig<T>(key: string, value: T): Promise<void> {
  await vscode.workspace
    .getConfiguration("pendix")
    .update(key, value, vscode.ConfigurationTarget.Global)
}

function disposePendixTerminals(): void {
  for (const terminal of vscode.window.terminals) {
    if (terminal.name.startsWith("Pendix")) terminal.dispose()
  }
}

suite("Pendix extension", () => {
  let api: ExtensionApi

  suiteSetup(async () => {
    writeJson("whoami.json", {
      signed_in: true,
      offline: false,
      id: "user-1",
      display_name: "Tomi Teen",
      plan: "solo",
      credits: 7,
      account_kind: "teen",
      teach_lock: "none",
      entitlements: {},
    })
    writeJson("sessions.json", {
      sessions: [5, 4, 3, 2, 1].map((score) => session(`s${score}`, `Project ${score}`, score)),
    })

    const extension = vscode.extensions.getExtension(EXTENSION_ID)
    assert.ok(extension, `Extension ${EXTENSION_ID} was not found.`)
    api = (await extension.activate()) as ExtensionApi
    await api.refresh()
  })

  setup(() => {
    disposePendixTerminals()
    fs.writeFileSync(fakeLog!, "")
  })

  teardown(() => {
    disposePendixTerminals()
  })

  test("both commands register", async () => {
    const commands = await vscode.commands.getCommands(true)
    assert.ok(commands.includes("pendix.open"))
    assert.ok(commands.includes("pendix.addFileToPrompt"))
    assert.ok(commands.includes("pendix.openDashboard"))
  })

  test("Pendix: Open creates one terminal running pendix and focuses it", async () => {
    await setConfig("cliPath", "pendix")
    await vscode.commands.executeCommand("pendix.open")
    await waitFor(() => vscode.window.terminals.some((terminal) => terminal.name === "Pendix"))

    const first = vscode.window.terminals.find((terminal) => terminal.name === "Pendix")
    assert.ok(first)
    const workspace = vscode.workspace.workspaceFolders?.[0]
    assert.ok(workspace)
    assert.equal(
      (first.creationOptions as vscode.TerminalOptions).cwd?.toString(),
      workspace.uri.toString(),
    )
    await waitFor(() => fs.readFileSync(fakeLog!, "utf8").includes("terminal"))
    assert.equal(api.getState().lastTerminalCommand, "pendix")

    await vscode.commands.executeCommand("pendix.open")
    await waitFor(
      () => vscode.window.terminals.filter((terminal) => terminal.name === "Pendix").length === 1,
    )
    assert.equal(
      vscode.window.terminals.find((terminal) => terminal.name === "Pendix"),
      first,
      "The second open should focus the existing terminal.",
    )
  })

  test("Pendix: Add file to prompt sends the path and selected lines", async () => {
    await setConfig("cliPath", "pendix")
    const workspace = vscode.workspace.workspaceFolders?.[0]
    assert.ok(workspace, "The test workspace is missing.")
    const document = await vscode.workspace.openTextDocument(
      vscode.Uri.joinPath(workspace.uri, "sample.ts"),
    )
    const editor = await vscode.window.showTextDocument(document)
    editor.selection = new vscode.Selection(1, 0, 2, 0)

    await vscode.commands.executeCommand("pendix.open")
    await waitFor(() => vscode.window.terminals.some((terminal) => terminal.name === "Pendix"))
    await vscode.commands.executeCommand("pendix.addFileToPrompt")
    await waitFor(() => api.getState().lastPromptReference !== null)
    assert.equal(api.getState().lastPromptReference, "@sample.ts#2-3")
  })

  test("a missing binary shows the install notice", async () => {
    const missing = `pendix-not-installed-${Date.now()}`
    await setConfig("cliPath", missing)
    try {
      await vscode.commands.executeCommand("pendix.open")
      await waitFor(() => api.getState().lastNotice !== null)
      const notice = api.getState().lastNotice
      assert.ok(notice)
      assert.match(notice.message, /not installed/i)
      assert.deepEqual(notice.actions, ["Install with npm", "Other ways"])
      assert.equal(vscode.window.terminals.some((terminal) => terminal.name === "Pendix"), false)
    } finally {
      await setConfig("cliPath", "pendix")
    }
  })

  test("the install action runs npm i -g pendix", async () => {
    await vscode.commands.executeCommand("pendix.install")
    await waitFor(() =>
      vscode.window.terminals.some((terminal) => terminal.name === "Pendix install"),
    )
    assert.equal(api.getState().lastTerminalCommand, "npm i -g pendix")
  })

  test("the sidebar and status bar render data from the fake JSON", async () => {
    writeJson("whoami.json", {
      signed_in: true,
      offline: false,
      id: "user-1",
      display_name: "Tomi Teen",
      plan: "solo",
      credits: 7,
      account_kind: "teen",
      teach_lock: "none",
      entitlements: {},
    })
    writeJson("sessions.json", {
      sessions: [6, 5, 4, 3, 2, 1].map((score) => session(`s${score}`, `Project ${score}`, score)),
    })

    await vscode.commands.executeCommand("pendix.refresh")
    await waitFor(() => api.getState().statusBarText.includes("solo"))

    const state = api.getState()
    assert.match(state.statusBarText, /Pendix/)
    assert.match(state.statusBarText, /solo/)
    assert.equal(state.statusBarColor, "#FF5A1F")
    assert.equal(state.sidebar?.plan, "solo")
    assert.equal(state.sidebar?.credits, 7)
    assert.equal(state.sidebar?.sessions.length, 5)
    assert.equal(state.sidebar?.sessions[0]?.project, "Project 6")
    assert.equal(state.sidebar?.sessions[0]?.score, 6)
    assert.match(state.sidebarHtml, /Project 6/)
    assert.match(state.sidebarHtml, /solo/)
    assert.match(state.sidebarHtml, /Credits/)
    assert.match(state.sidebarHtml, />7</)
    assert.match(state.sidebarHtml, /Open Pendix/)
    assert.match(state.sidebarHtml, /Dashboard/)

    const calls = fs.readFileSync(fakeLog!, "utf8")
    assert.match(calls, /whoami --json/)
    assert.match(calls, /sessions --json/)

    const defaultSeconds = vscode.workspace
      .getConfiguration("pendix")
      .inspect<number>("scoreDisplaySeconds")?.defaultValue
    assert.equal(defaultSeconds, 10)

    await setConfig("scoreDisplaySeconds", 1)
    try {
      writeJson("sessions.json", {
        sessions: [
          session("new", "Fresh Project", 9),
          ...[6, 5, 4, 3, 2, 1].map((score) => session(`s${score}`, `Project ${score}`, score)),
        ],
      })
      await vscode.commands.executeCommand("pendix.refresh")
      await waitFor(() => api.getState().statusBarText.includes("9/10"))
      assert.match(api.getState().statusBarText, /Pendix/)
      await waitFor(() => !api.getState().statusBarText.includes("9/10"), 3_000)
      assert.match(api.getState().statusBarText, /solo/)
    } finally {
      await setConfig("scoreDisplaySeconds", 10)
    }
  })
})
