import { randomUUID } from "node:crypto"
import { appendFile, mkdir } from "node:fs/promises"
import path from "node:path"
import { McpServer, type CallToolResult } from "@modelcontextprotocol/server"
import { serveStdio } from "@modelcontextprotocol/server/stdio"
import { handleSessionEnd, redactRecord, sessionFilePath, type FetchFn, type RecorderRecord, type RecorderStateStore } from "@pendix/recorder"
import type { PlanEntitlements, PlanId } from "@pendix/shared/plans"
import { RUBRIC } from "@pendix/shared/rubric"
import { DEFAULT_PENDIX_WEB_URL } from "@pendix/shared/urls"
import * as z from "zod"

export interface PendixMcpAccount {
  readonly display_name: string
  readonly plan: PlanId
  readonly credits: number
  readonly entitlements: PlanEntitlements
  readonly offline?: boolean
}

export type PendixMcpAuth =
  | { readonly signedIn: true; readonly token: string; readonly account: PendixMcpAccount }
  | { readonly signedIn: false; readonly message: string }

export interface PendixMcpOptions {
  readonly dataDir: string
  readonly apiUrl: string
  readonly projectDir: string
  readonly stateStore: RecorderStateStore
  readonly getAuth: (force?: boolean) => Promise<PendixMcpAuth>
  readonly fetchFn?: FetchFn
  readonly now?: () => number
}

type StartSource = "claude-code" | "codex" | "other"

interface ActiveSession {
  readonly id: string
  readonly project: string
  readonly source: StartSource
  promptCount: number
  turnCount: number
}

function textResult(text: string): CallToolResult {
  return { content: [{ type: "text", text }] }
}

function errorResult(text: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text }] }
}

function loginText(auth: { readonly message: string }): string {
  const message = auth.message.trim()
  if (message.toLowerCase().includes("pendix login")) return message
  return `Run \`pendix login\` to sign in.${message ? `\n${message}` : ""}`
}

function scoreLabel(value: unknown): string {
  return typeof value === "number" ? `${value}/10` : "not scored"
}

function subscriber(account: PendixMcpAccount): boolean {
  return account.plan === "solo" || account.plan === "mentored"
}

const TEACH_TIPS: Readonly<Record<string, string>> = {
  goal: "Say what finished looks like. A clear result is easier to check than a general topic.",
  context: "Name the files, the stack and what is happening now. The agent should not have to guess.",
  constraints: "Say what must not change, which versions matter and the style to keep.",
  verification: "Give the exact test command or the observable result that proves it works.",
  steps: "Keep one ask to one step. A small ordered list is easier to finish and check.",
}

function teachTip(topic: string): string {
  const key = topic.trim().toLowerCase()
  const definition = RUBRIC[key as keyof typeof RUBRIC]
  if (!definition) {
    return `${topic.trim()}: start with the result you want, name the files and current state, set the limits, and say how to check the result.`
  }
  return `${definition.label}: aim for ${definition.levels[2]}. ${TEACH_TIPS[definition.key]}`
}

async function appendRecord(dataDir: string, record: RecorderRecord): Promise<void> {
  const filePath = sessionFilePath(dataDir, record.session_id)
  await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 })
  await appendFile(filePath, `${JSON.stringify(record)}\n`, { encoding: "utf8", mode: 0o600 })
}

function normalizeFiles(
  files: readonly (
    | string
    | { readonly path: string; readonly lines_added?: number; readonly lines_removed?: number }
  )[],
): readonly { readonly path: string; readonly lines_added: number; readonly lines_removed: number }[] {
  return files.map((file) =>
    typeof file === "string"
      ? { path: file, lines_added: 0, lines_removed: 0 }
      : {
          path: file.path,
          lines_added: file.lines_added ?? 0,
          lines_removed: file.lines_removed ?? 0,
        },
  )
}

function normalizeTools(tools: readonly string[] | Readonly<Record<string, number>>): Record<string, number> {
  if (Array.isArray(tools)) {
    const counts: Record<string, number> = {}
    for (const tool of tools) counts[tool] = (counts[tool] ?? 0) + 1
    return counts
  }
  const counts: Record<string, number> = {}
  for (const [name, count] of Object.entries(tools)) {
    if (Number.isInteger(count) && count > 0) counts[name] = count
  }
  return counts
}

export function createPendixMcpServer(options: PendixMcpOptions): McpServer {
  const fetchFn = options.fetchFn ?? fetch
  const now = options.now ?? (() => Date.now())
  const sessions = new Map<string, ActiveSession>()

  async function auth(force = false): Promise<PendixMcpAuth> {
    try {
      return await options.getAuth(force)
    } catch {
      return { signedIn: false, message: "Could not check your sign-in." }
    }
  }

  async function getJson(pathname: string, token: string): Promise<unknown> {
    const response = await fetchFn(`${options.apiUrl.replace(/\/$/, "")}${pathname}`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5_000),
    })
    if (!response.ok) throw new Error(`Pendix API returned status ${response.status}.`)
    return response.json()
  }

  const server = new McpServer({ name: "pendix", version: "0.1.0" })

  server.registerTool(
    "pendix_status",
    {
      description: "Show the signed-in Pendix name, plan, credits and whether a session is recording.",
      inputSchema: {},
    },
    async () => {
      const current = await auth(true)
      if (!current.signedIn) return textResult(loginText(current))
      const active = [...sessions.values()]
      const recording =
        active.length === 0
          ? "no"
          : `yes (${active.map((session) => `${session.project} ${session.id}`).join(", ")})`
      return textResult(
        [
          `Name: ${current.account.display_name}`,
          `Plan: ${current.account.plan}`,
          `Credits: ${current.account.credits}`,
          `Recording: ${recording}`,
        ].join("\n"),
      )
    },
  )

  server.registerTool(
    "pendix_start_session",
    {
      description: "Start a Pendix session for an editor or agent.",
      inputSchema: {
        source: z.enum(["claude-code", "codex", "other"]),
        project: z.string().trim().min(1).max(200),
      },
    },
    async ({ source, project }) => {
      const current = await auth()
      if (!current.signedIn) return textResult(loginText(current))
      const id = randomUUID()
      const time = new Date(now()).toISOString()
      await appendRecord(options.dataDir, {
        type: "start",
        session_id: id,
        time,
        project_name: project,
        provider: source,
        model: "mcp",
        teach_mode: false,
      })
      sessions.set(id, { id, project, source, promptCount: 0, turnCount: 0 })
      return textResult(`Session started: ${id}\nSource: ${source}\nProject: ${project}`)
    },
  )

  server.registerTool(
    "pendix_log_prompt",
    {
      description: "Log a prompt in an active Pendix session. The prompt is redacted locally.",
      inputSchema: {
        session_id: z.string().uuid(),
        prompt: z.string().trim().min(1).max(10_000),
      },
    },
    async ({ session_id, prompt }) => {
      const current = await auth()
      if (!current.signedIn) return textResult(loginText(current))
      const session = sessions.get(session_id)
      if (!session) return errorResult("No active session with that id. Start one with pendix_start_session.")
      const redacted = redactRecord({
        type: "prompt",
        session_id,
        time: new Date(now()).toISOString(),
        text: prompt,
        files: [],
      })
      await appendRecord(options.dataDir, redacted.record)
      session.promptCount += 1
      return textResult(`Prompt logged. ${session.promptCount} prompts in this session.`)
    },
  )

  server.registerTool(
    "pendix_log_turn",
    {
      description: "Log a completed turn with its summary, changed files and tools used.",
      inputSchema: {
        session_id: z.string().uuid(),
        summary: z.string().trim().min(1).max(10_000),
        files_changed: z
          .array(
            z.union([
              z.string(),
              z.object({
                path: z.string().min(1),
                lines_added: z.number().int().min(0).optional(),
                lines_removed: z.number().int().min(0).optional(),
              }),
            ]),
          )
          .max(100)
          .default([]),
        tools_used: z
          .union([z.array(z.string().min(1)).max(100), z.record(z.string(), z.number().int().min(0))])
          .default([]),
      },
    },
    async ({ session_id, summary, files_changed, tools_used }) => {
      const current = await auth()
      if (!current.signedIn) return textResult(loginText(current))
      const session = sessions.get(session_id)
      if (!session) return errorResult("No active session with that id. Start one with pendix_start_session.")
      const redacted = redactRecord({
        type: "turn",
        session_id,
        time: new Date(now()).toISOString(),
        tools: normalizeTools(tools_used),
        files_changed: normalizeFiles(files_changed),
        commands: [],
        errored: false,
        reply_preview: summary.slice(0, 500),
      })
      await appendRecord(options.dataDir, redacted.record)
      session.turnCount += 1
      return textResult(`Turn logged. ${session.turnCount} turns in this session.`)
    },
  )

  server.registerTool(
    "pendix_end_session",
    {
      description:
        "End an active session. grade=true means you agree to grading consent and any stated credit charge.",
      inputSchema: {
        session_id: z.string().uuid(),
        grade: z.boolean(),
      },
    },
    async ({ session_id, grade }) => {
      const current = await auth(true)
      if (!current.signedIn) return textResult(loginText(current))
      const session = sessions.get(session_id)
      if (!session) return errorResult("No active session with that id. Start one with pendix_start_session.")

      await appendRecord(options.dataDir, {
        type: "end",
        session_id,
        time: new Date(now()).toISOString(),
        reason: "quit",
      })
      sessions.delete(session_id)

      if (!grade) return textResult("Session ended. Grading was not requested.")

      const result = await handleSessionEnd({
        sessionId: session.id,
        projectKey: session.project,
        projectDir: options.projectDir,
        dataDir: options.dataDir,
        stateStore: options.stateStore,
        apiUrl: options.apiUrl,
        authToken: current.token,
        account: {
          plan: current.account.plan,
          credits: current.account.credits,
          entitlements: { grading: current.account.entitlements.grading },
          offline: current.account.offline,
        },
        source: session.source,
        now,
        fetchFn,
        write: (text) => {
          process.stderr.write(text)
        },
        promptConsent: async () => true,
        promptCreditChoice: async () => "yes",
      })

      switch (result.action) {
        case "uploaded":
          return textResult(`Session uploaded for grading. Report id: ${result.remoteId}.`)
        case "queued":
          return textResult("Session queued for grading. It will upload when Pendix can reach the API.")
        case "nudged":
        case "skipped_free":
          return textResult(
            `This session was not uploaded. Free accounts need credits or a subscription to grade. See ${DEFAULT_PENDIX_WEB_URL}/billing.`,
          )
        case "declined_credit":
          return textResult("The session ended without grading because the credit charge was not confirmed.")
        case "declined_consent":
          return textResult("The session ended without grading because grading consent was not given.")
        case "rejected":
          return errorResult(`Grading upload rejected: ${result.message}`)
      }
    },
  )

  server.registerTool(
    "pendix_last_report",
    {
      description: "Show the latest scores and the two weakest prompts with improved versions.",
      inputSchema: {},
    },
    async () => {
      const current = await auth()
      if (!current.signedIn) return textResult(loginText(current))
      try {
        const list = (await getJson("/sessions", current.token)) as {
          sessions?: ReadonlyArray<Record<string, unknown>>
        }
        const latest = list.sessions?.find((session) => session.status === "graded")
        if (!latest || typeof latest.id !== "string") return textResult("No graded report yet.")
        const detail = (await getJson(`/sessions/${encodeURIComponent(latest.id)}`, current.token)) as {
          session?: Record<string, unknown>
          prompts?: ReadonlyArray<Record<string, unknown>>
          understanding?: Record<string, unknown> | null
        }
        const prompts = [...(detail.prompts ?? [])]
          .filter((prompt): prompt is Record<string, unknown> & { total: number } => typeof prompt.total === "number")
          .sort((left, right) => left.total - right.total)
          .slice(0, 2)
        const project = typeof detail.session?.project_title === "string" ? detail.session.project_title : "Latest session"
        const lines = [
          `Latest report: ${project}`,
          `Score: ${scoreLabel(detail.session?.score)}`,
          `Understanding: ${scoreLabel(detail.understanding?.score)}`,
        ]
        if (prompts.length === 0) {
          lines.push("No prompts in this report.")
        } else {
          lines.push("Weakest prompts:")
          prompts.forEach((prompt, index) => {
            const text = typeof prompt.text === "string" ? prompt.text : "Prompt"
            const improved = typeof prompt.improved_prompt === "string" ? prompt.improved_prompt : ""
            lines.push(`${index + 1}. ${scoreLabel(prompt.total)}: ${text}`)
            if (improved) lines.push(`   Improved: ${improved}`)
          })
        }
        return textResult(lines.join("\n"))
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : "Could not load the latest report.")
      }
    },
  )

  server.registerTool(
    "pendix_teach_tip",
    {
      description: "Get a short plain-English teaching tip for a topic.",
      inputSchema: {
        topic: z.string().trim().min(1).max(100),
      },
    },
    async ({ topic }) => {
      const current = await auth()
      if (!current.signedIn) return textResult(loginText(current))
      if (!subscriber(current.account)) {
        return textResult(
          `Teach tips are part of Solo and Mentored plans. Upgrade at ${DEFAULT_PENDIX_WEB_URL}/billing.`,
        )
      }
      return textResult(teachTip(topic))
    },
  )

  return server
}

export async function servePendixMcp(options: PendixMcpOptions): Promise<void> {
  const handle = serveStdio(() => createPendixMcpServer(options))
  if (!process.stdin.readableEnded && !process.stdin.destroyed) {
    await new Promise<void>((resolve) => {
      let finished = false
      const finish = () => {
        if (finished) return
        finished = true
        process.stdin.off("end", finish)
        process.stdin.off("close", finish)
        resolve()
      }
      process.stdin.once("end", finish)
      process.stdin.once("close", finish)
    })
  }
  await handle.close()
}
