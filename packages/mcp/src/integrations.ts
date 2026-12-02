import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
  appendFileSync,
} from "node:fs"
import os from "node:os"
import path from "node:path"
import {
  handleSessionEnd,
  redactRecord,
  sessionFilePath,
  toRelativePath,
  truncateReply,
  type FetchFn,
  type RecorderRecord,
  type RecorderStateStore,
} from "@pendix/recorder"
import { CREDIT_COSTS } from "@pendix/shared/plans"
import type { PendixMcpAuth } from "./auth.js"

const CLAUDE_HOOK_COMMAND = "pendix hook claude-code"
const CODEX_HOOK_COMMAND = "pendix hook codex"
const CLAUDE_HOOK_EVENTS = ["UserPromptSubmit", "Stop", "SessionEnd"] as const
const CODEX_INSTRUCTIONS_START = "<!-- pendix:start -->"
const CODEX_INSTRUCTIONS_END = "<!-- pendix:end -->"

export interface HookPayload {
  readonly session_id?: string
  readonly hook_event_name?: string
  readonly prompt?: string
  readonly transcript_path?: string | null
  readonly cwd?: string
  readonly last_assistant_message?: string | null
  readonly reason?: string
}

export interface HookDeps {
  readonly dataDir: string
  readonly stateStore: RecorderStateStore
  readonly apiUrl: string
  readonly getAuth: (force?: boolean) => Promise<PendixMcpAuth>
  readonly fetchFn?: FetchFn
  readonly now?: () => number
  readonly write?: (text: string) => void
}

export interface HookForegroundOptions {
  readonly spoolDir: string
  readonly spawnBackground?: (spoolPath: string) => void
  readonly now?: () => number
}

export interface ConnectOptions {
  readonly home?: string
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly write?: (text: string) => void
  readonly hooks?: boolean
  readonly now?: () => number
}

interface TurnSummary {
  readonly tools: Readonly<Record<string, number>>
  readonly files: readonly { readonly path: string; readonly lines_added: number; readonly lines_removed: number }[]
  readonly errored: boolean
  readonly reply: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function payloadFrom(raw: string): HookPayload | undefined {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isRecord(parsed)) return undefined
    return parsed as HookPayload
  } catch {
    return undefined
  }
}

function sourceLabel(source: "claude-code" | "codex"): string {
  return source === "claude-code" ? "Claude Code" : "Codex"
}

function projectName(payload: HookPayload, source: "claude-code" | "codex"): string {
  const cwd = typeof payload.cwd === "string" ? payload.cwd.replaceAll("\\", "/").replace(/\/+$/, "") : ""
  return cwd.split("/").filter(Boolean).at(-1) || sourceLabel(source)
}

function appendRecord(dataDir: string, record: RecorderRecord): void {
  const filePath = sessionFilePath(dataDir, record.session_id)
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  appendFileSync(filePath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 })
}

function hasStartRecord(dataDir: string, sessionId: string): boolean {
  const filePath = sessionFilePath(dataDir, sessionId)
  if (!existsSync(filePath)) return false
  try {
    return readFileSync(filePath, "utf8")
      .split(/\r?\n/)
      .some((line) => {
        if (!line.trim()) return false
        try {
          const parsed: unknown = JSON.parse(line)
          return isRecord(parsed) && parsed.type === "start"
        } catch {
          return false
        }
      })
  } catch {
    return false
  }
}

function ensureStart(
  payload: HookPayload,
  source: "claude-code" | "codex",
  deps: HookDeps,
  sessionId: string,
): void {
  if (hasStartRecord(deps.dataDir, sessionId)) return
  appendRecord(deps.dataDir, {
    type: "start",
    session_id: sessionId,
    time: new Date((deps.now ?? Date.now)()).toISOString(),
    project_name: projectName(payload, source),
    provider: source,
    model: source,
    teach_mode: false,
  })
}

function contentItems(entry: Record<string, unknown>): readonly Record<string, unknown>[] {
  const message = isRecord(entry.message) ? entry.message : undefined
  const content = Array.isArray(entry.content)
    ? entry.content
    : message && Array.isArray(message.content)
      ? message.content
      : message && typeof message.content === "string"
        ? message.content
        : undefined
  if (typeof content === "string") return content.trim() ? [{ type: "text", text: content }] : []
  return (content ?? []).filter(isRecord)
}

function isUserPromptEntry(entry: Record<string, unknown>): boolean {
  const message = isRecord(entry.message) ? entry.message : undefined
  const role = typeof message?.role === "string" ? message.role : entry.type
  if (role !== "user") return false
  const content = Array.isArray(entry.content)
    ? entry.content
    : message && Array.isArray(message.content)
      ? message.content
      : message && typeof message.content === "string"
        ? message.content
        : undefined
  if (typeof content === "string") return content.trim().length > 0
  const items = contentItems(entry)
  if (items.some((item) => item.type === "tool_result")) return false
  return items.some((item) => item.type === "text")
}

function summarizeTranscript(
  transcriptPath: string | null | undefined,
  cwd: string | undefined,
  lastAssistantMessage: string | null | undefined,
): TurnSummary {
  const tools: Record<string, number> = {}
  const files = new Map<string, { path: string; lines_added: number; lines_removed: number }>()
  let errored = false
  let lastText = ""
  let entries: Record<string, unknown>[] = []

  if (transcriptPath && existsSync(transcriptPath)) {
    try {
      entries = readFileSync(transcriptPath, "utf8")
        .split(/\r?\n/)
        .flatMap((line): Record<string, unknown>[] => {
          if (!line.trim()) return []
          try {
            const parsed: unknown = JSON.parse(line)
            return isRecord(parsed) ? [parsed] : []
          } catch {
            return []
          }
        })
    } catch {
      entries = []
    }
  }

  let startIndex = 0
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (isUserPromptEntry(entries[index]!)) {
      startIndex = index + 1
      break
    }
  }

  for (const entry of entries.slice(startIndex)) {
    if (entry.type === "error" || (isRecord(entry.message) && entry.message.type === "error")) {
      errored = true
    }
    for (const item of contentItems(entry)) {
      if (item.type === "tool_use" && typeof item.name === "string") {
        tools[item.name] = (tools[item.name] ?? 0) + 1
        const input = isRecord(item.input) ? item.input : undefined
        const rawPath =
          input && (input.file_path ?? input.path ?? input.notebook_path)
        if (typeof rawPath === "string" && rawPath) {
          const relative = toRelativePath(rawPath, cwd)
          files.set(relative, {
            path: relative,
            lines_added: 0,
            lines_removed: 0,
          })
        }
      }
      if (item.type === "tool_result" && item.is_error === true) {
        errored = true
      }
      if (item.type === "text" && typeof item.text === "string" && item.text.trim()) {
        lastText = item.text
      }
    }
  }

  const reply = lastAssistantMessage?.trim() || lastText.trim() || "Turn completed."
  return {
    tools,
    files: [...files.values()],
    errored,
    reply: truncateReply(reply),
  }
}

function shouldAutoGrade(
  source: "claude-code" | "codex",
  state: ReturnType<RecorderStateStore["load"]>,
  auth: PendixMcpAuth,
): boolean {
  if (!auth.signedIn) return false
  if (state.grading_consent?.granted !== true) return false
  const subscriber = auth.account.plan === "solo" || auth.account.plan === "mentored"
  if (subscriber) return true
  const always = source === "claude-code" ? state.always_grade_claude_code : state.always_grade_codex
  return always && auth.account.credits >= CREDIT_COSTS.sessionGrade
}

async function gradeSession(
  sessionId: string,
  payload: HookPayload,
  source: "claude-code" | "codex",
  deps: HookDeps,
): Promise<void> {
  const state = deps.stateStore.load()
  const auth = await deps.getAuth(true)
  if (!shouldAutoGrade(source, state, auth)) return
  if (!auth.signedIn) return
  await handleSessionEnd({
    sessionId,
    projectKey: projectName(payload, source),
    projectDir: typeof payload.cwd === "string" ? payload.cwd : undefined,
    dataDir: deps.dataDir,
    stateStore: deps.stateStore,
    apiUrl: deps.apiUrl,
    authToken: auth.token,
    account: {
      plan: auth.account.plan,
      credits: auth.account.credits,
      entitlements: { grading: auth.account.entitlements.grading },
      offline: auth.account.offline,
    },
    source,
    now: deps.now,
    fetchFn: deps.fetchFn,
    write: deps.write ?? ((text) => process.stderr.write(text)),
    promptConsent: async () => true,
    promptCreditChoice: async () => "yes",
  })
}

async function processHook(
  payload: HookPayload,
  source: "claude-code" | "codex",
  deps: HookDeps,
): Promise<void> {
  if (typeof payload.session_id !== "string" || payload.session_id.length === 0) return
  if (typeof payload.hook_event_name !== "string") return
  const sessionId = payload.session_id
  const event = payload.hook_event_name
  const time = new Date((deps.now ?? Date.now)()).toISOString()

  if (event === "UserPromptSubmit") {
    ensureStart(payload, source, deps, sessionId)
    if (typeof payload.prompt !== "string" || !payload.prompt.trim()) return
    const redacted = redactRecord({
      type: "prompt",
      session_id: sessionId,
      time,
      text: payload.prompt,
      files: [],
    })
    appendRecord(deps.dataDir, redacted.record)
    return
  }

  if (event === "Stop") {
    ensureStart(payload, source, deps, sessionId)
    const summary = summarizeTranscript(
      payload.transcript_path,
      typeof payload.cwd === "string" ? payload.cwd : undefined,
      payload.last_assistant_message,
    )
    const redacted = redactRecord({
      type: "turn",
      session_id: sessionId,
      time,
      tools: summary.tools,
      files_changed: summary.files,
      commands: [],
      errored: summary.errored,
      reply_preview: summary.reply,
    })
    appendRecord(deps.dataDir, redacted.record)
    return
  }

  if (event === "SessionEnd") {
    if (!hasStartRecord(deps.dataDir, sessionId)) return
    appendRecord(deps.dataDir, {
      type: "end",
      session_id: sessionId,
      time,
      reason: "quit",
    })
    await gradeSession(sessionId, payload, source, deps)
  }
}

export async function processClaudeCodeHook(payload: HookPayload, deps: HookDeps): Promise<void> {
  await processHook(payload, "claude-code", deps)
}

export async function processCodexHook(payload: HookPayload, deps: HookDeps): Promise<void> {
  await processHook(payload, "codex", deps)
}

function defaultSpawnBackground(spoolPath: string): void {
  const script = process.argv[1]
  const sourceMode = Boolean(script && /\.(?:[cm]?[jt]s|tsx|jsx)$/.test(script))
  const execArgv = sourceMode
    ? process.execArgv.filter((arg) => arg.startsWith("--tsconfig") || arg.startsWith("--conditions"))
    : []
  const args = sourceMode
    ? [...execArgv, ...process.argv.slice(1), "--process", spoolPath]
    : [...process.argv.slice(2), "--process", spoolPath]
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: "ignore",
    env: process.env,
    windowsHide: true,
  })
  child.unref()
}

export async function handleClaudeCodeHook(
  input: string,
  options: HookForegroundOptions,
): Promise<void> {
  const payload = payloadFrom(input)
  if (!payload?.session_id || !payload.hook_event_name) return
  mkdirSync(options.spoolDir, { recursive: true, mode: 0o700 })
  const spoolPath = path.join(options.spoolDir, `${randomUUID()}.json`)
  writeFileSync(spoolPath, input, { encoding: "utf8", mode: 0o600 })
  ;(options.spawnBackground ?? defaultSpawnBackground)(spoolPath)
}

function backupPath(filePath: string): string {
  return `${filePath}.pendix-backup`
}

function absentPath(filePath: string): string {
  return `${filePath}.pendix-backup.absent`
}

function ensureBackup(filePath: string): void {
  const backup = backupPath(filePath)
  const absent = absentPath(filePath)
  if (existsSync(backup) || existsSync(absent)) return
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  if (existsSync(filePath)) {
    copyFileSync(filePath, backup)
    chmodSync(backup, 0o600)
    return
  }
  writeFileSync(absent, "", { encoding: "utf8", mode: 0o600 })
  chmodSync(absent, 0o600)
}

function restoreBackup(filePath: string): boolean {
  const backup = backupPath(filePath)
  const absent = absentPath(filePath)
  if (existsSync(backup)) {
    mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
    copyFileSync(backup, filePath)
    rmSync(backup, { force: true })
    return true
  }
  if (existsSync(absent)) {
    rmSync(filePath, { force: true })
    rmSync(absent, { force: true })
    return true
  }
  return false
}

function readJsonObject(filePath: string): Record<string, unknown> {
  if (!existsSync(filePath)) return {}
  const raw = readFileSync(filePath, "utf8")
  if (!raw.trim()) return {}
  const parsed: unknown = JSON.parse(raw)
  if (!isRecord(parsed)) throw new Error(`${filePath} must contain a JSON object.`)
  return parsed
}

function writeJsonObject(filePath: string, value: Record<string, unknown>): void {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 })
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })
}

function addHook(
  hooks: Record<string, unknown>,
  event: string,
  command: string,
  timeout: number,
): boolean {
  const groups = Array.isArray(hooks[event]) ? [...hooks[event]] : []
  const present = groups.some(
    (group) =>
      isRecord(group) &&
      Array.isArray(group.hooks) &&
      group.hooks.some((hook) => isRecord(hook) && hook.command === command),
  )
  if (present) return false
  groups.push({ hooks: [{ type: "command", command, timeout }] })
  hooks[event] = groups
  return true
}

function ensureHooks(settings: Record<string, unknown>, command: string): boolean {
  const hooks = isRecord(settings.hooks) ? { ...settings.hooks } : {}
  let changed = false
  for (const event of CLAUDE_HOOK_EVENTS) {
    const timeout = event === "SessionEnd" ? 3 : 5
    changed = addHook(hooks, event, command, timeout) || changed
  }
  settings.hooks = hooks
  return changed
}

function ensureClaudeMcp(claudeJson: Record<string, unknown>): boolean {
  const servers = isRecord(claudeJson.mcpServers) ? { ...claudeJson.mcpServers } : {}
  if (isRecord(servers.pendix)) return false
  servers.pendix = { type: "stdio", command: "pendix", args: ["mcp"] }
  claudeJson.mcpServers = servers
  return true
}

function claudeConfigDir(home: string, env: Readonly<Record<string, string | undefined>>): string {
  return env.CLAUDE_CONFIG_DIR?.trim() || path.join(home, ".claude")
}

function claudeJsonPath(home: string, env: Readonly<Record<string, string | undefined>>): string {
  return env.PENDIX_CLAUDE_JSON_PATH?.trim() || path.join(home, ".claude.json")
}

function codexHome(home: string, env: Readonly<Record<string, string | undefined>>): string {
  return env.CODEX_HOME?.trim() || path.join(home, ".codex")
}

function output(options: ConnectOptions, text: string): void {
  ;(options.write ?? ((value) => process.stdout.write(value)))(text)
}

export async function connectClaudeCode(options: ConnectOptions = {}): Promise<void> {
  const home = options.home ?? os.homedir()
  const env = options.env ?? process.env
  const settingsPath = path.join(claudeConfigDir(home, env), "settings.json")
  const jsonPath = claudeJsonPath(home, env)
  ensureBackup(settingsPath)
  ensureBackup(jsonPath)

  const settings = readJsonObject(settingsPath)
  const settingsChanged = ensureHooks(settings, CLAUDE_HOOK_COMMAND)
  if (settingsChanged || !existsSync(settingsPath)) writeJsonObject(settingsPath, settings)

  const claudeJson = readJsonObject(jsonPath)
  const mcpChanged = ensureClaudeMcp(claudeJson)
  if (mcpChanged || !existsSync(jsonPath)) writeJsonObject(jsonPath, claudeJson)

  output(
    options,
    [
      "Claude Code connected.",
      `Hooks ${settingsChanged ? "added" : "already present"}: ${settingsPath}`,
      `MCP server ${mcpChanged ? "registered" : "already present"}: ${jsonPath}`,
      `Backups: ${backupPath(settingsPath)}, ${backupPath(jsonPath)}`,
      "Teach mode is only in Pendix itself.",
      "",
    ].join("\n"),
  )
}

export async function disconnectClaudeCode(options: ConnectOptions = {}): Promise<void> {
  const home = options.home ?? os.homedir()
  const env = options.env ?? process.env
  const settingsPath = path.join(claudeConfigDir(home, env), "settings.json")
  const jsonPath = claudeJsonPath(home, env)
  const settingsRestored = restoreBackup(settingsPath)
  const jsonRestored = restoreBackup(jsonPath)
  output(
    options,
    [
      "Claude Code disconnected.",
      `${settingsRestored ? "Restored" : "No backup for"}: ${settingsPath}`,
      `${jsonRestored ? "Restored" : "No backup for"}: ${jsonPath}`,
      "",
    ].join("\n"),
  )
}

function codexHooksEnabled(config: string, env: Readonly<Record<string, string | undefined>>): boolean {
  if (env.PENDIX_CODEX_HOOKS === "0") return false
  if (env.PENDIX_CODEX_HOOKS === "1") return true
  let section = ""
  for (const line of config.split(/\r?\n/)) {
    const trimmed = line.trim()
    const header = /^\[([^\]]+)\]$/.exec(trimmed)
    if (header) {
      section = header[1]!.trim()
      continue
    }
    if (section === "features" && /^(hooks|codex_hooks)\s*=\s*false\s*$/.test(trimmed)) return false
  }
  return true
}

function ensureCodexMcp(config: string): { text: string; changed: boolean } {
  if (/^\s*\[mcp_servers\.pendix\]\s*$/m.test(config)) return { text: config, changed: false }
  const base = config.trimEnd()
  const block = '[mcp_servers.pendix]\ncommand = "pendix"\nargs = ["mcp"]\n'
  return { text: base ? `${base}\n\n${block}` : block, changed: true }
}

function codexInstructionPath(codexDir: string): string {
  const override = path.join(codexDir, "AGENTS.override.md")
  return existsSync(override) ? override : path.join(codexDir, "AGENTS.md")
}

function codexInstructions(): string {
  return `${CODEX_INSTRUCTIONS_START}
## Pendix session recording

Use the Pendix MCP server for this session.

1. Call \`pendix_start_session\` with source "codex" and the current project as project before the first prompt.
2. Call \`pendix_log_prompt\` with each user message word for word.
3. Call \`pendix_end_session\` with grade true at the end.

This is less reliable than hooks because Codex has to remember to call these tools.
Teach mode is only in Pendix itself.
${CODEX_INSTRUCTIONS_END}
`
}

export async function connectCodex(options: ConnectOptions = {}): Promise<void> {
  const home = options.home ?? os.homedir()
  const env = options.env ?? process.env
  const codexDir = codexHome(home, env)
  const configPath = path.join(codexDir, "config.toml")
  const hooksPath = path.join(codexDir, "hooks.json")
  const instructionsPath = codexInstructionPath(codexDir)
  const configBefore = existsSync(configPath) ? readFileSync(configPath, "utf8") : ""
  const hooks = options.hooks ?? codexHooksEnabled(configBefore, env)

  ensureBackup(configPath)
  const mcp = ensureCodexMcp(configBefore)
  if (mcp.changed || !existsSync(configPath)) {
    mkdirSync(codexDir, { recursive: true, mode: 0o700 })
    writeFileSync(configPath, mcp.text, { encoding: "utf8", mode: 0o600 })
  }

  let hooksChanged = false
  let instructionsChanged = false
  if (hooks) {
    ensureBackup(hooksPath)
    const value = readJsonObject(hooksPath)
    const hookMap = isRecord(value.hooks) ? { ...value.hooks } : {}
    let changed = false
    for (const event of CLAUDE_HOOK_EVENTS) {
      changed = addHook(hookMap, event, CODEX_HOOK_COMMAND, event === "SessionEnd" ? 3 : 5) || changed
    }
    value.hooks = hookMap
    if (changed || !existsSync(hooksPath)) writeJsonObject(hooksPath, value)
    hooksChanged = changed
  } else {
    ensureBackup(instructionsPath)
    const current = existsSync(instructionsPath) ? readFileSync(instructionsPath, "utf8") : ""
    if (!current.includes(CODEX_INSTRUCTIONS_START)) {
      const next = current.trimEnd()
      writeFileSync(instructionsPath, `${next ? `${next}\n\n` : ""}${codexInstructions()}`, {
        encoding: "utf8",
        mode: 0o600,
      })
      instructionsChanged = true
    }
  }

  output(
    options,
    [
      "Codex connected.",
      `MCP server ${mcp.changed ? "registered" : "already present"}: ${configPath}`,
      hooks
        ? `Hooks ${hooksChanged ? "added" : "already present"}: ${hooksPath}`
        : `Instructions ${instructionsChanged ? "added" : "already present"}: ${instructionsPath}`,
      hooks
        ? "Open /hooks in Codex to review and trust the Pendix hooks."
        : "Codex hooks are off, so this uses instructions and is less reliable than hooks.",
      "Teach mode is only in Pendix itself.",
      "",
    ].join("\n"),
  )
}

export async function disconnectCodex(options: ConnectOptions = {}): Promise<void> {
  const home = options.home ?? os.homedir()
  const env = options.env ?? process.env
  const codexDir = codexHome(home, env)
  const configPath = path.join(codexDir, "config.toml")
  const hooksPath = path.join(codexDir, "hooks.json")
  const agentsPath = path.join(codexDir, "AGENTS.md")
  const overridePath = path.join(codexDir, "AGENTS.override.md")
  const restored = [configPath, hooksPath, agentsPath, overridePath].filter(restoreBackup)
  output(
    options,
    [
      "Codex disconnected.",
      ...(restored.length > 0 ? restored.map((file) => `Restored: ${file}`) : ["No Pendix backups found."]),
      "",
    ].join("\n"),
  )
}
