import { mkdtempSync, readFileSync, rmSync, mkdirSync, writeFileSync } from "node:fs"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/client"
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio"
import { entitlementsFor } from "@pendix/shared/plans"
import { afterAll, beforeAll, describe, expect, test } from "vitest"

const fixture = fileURLToPath(new URL("./fixtures/stdio-server.ts", import.meta.url))
const cliEntry = fileURLToPath(new URL("../../cli/src/index.ts", import.meta.url))
const tuiTsconfig = fileURLToPath(new URL("../../tui/tsconfig.json", import.meta.url))
const tempDirs: string[] = []
const clients: Client[] = []

function env(overrides: Readonly<Record<string, string | undefined>>): Record<string, string> {
  return Object.fromEntries(
    Object.entries({ ...process.env, ...overrides }).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  )
}

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "pendix-mcp-test-"))
  tempDirs.push(dir)
  return dir
}

async function connect(overrides: Readonly<Record<string, string | undefined>>): Promise<Client> {
  const client = new Client({ name: "pendix-mcp-test", version: "1.0.0" })
  const transport = new StdioClientTransport({
    command: "bun",
    args: [fixture],
    cwd: tempDir(),
    env: env(overrides),
  })
  await client.connect(transport)
  clients.push(client)
  return client
}

function textOf(result: Awaited<ReturnType<Client["callTool"]>>): string {
  return result.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
}

const report = {
  session: {
    id: "remote-1",
    project_title: "Demo Project",
    score: 8.4,
    understanding_score: 7,
    status: "graded",
    report_emailed: true,
    created_at: "2026-12-01T10:00:00.000Z",
  },
  prompts: [
    {
      id: "g1",
      prompt_index: 0,
      text: "Make it better",
      scores: { goal: 1, context: 1, constraints: 1, verification: 1, steps: 1 },
      reasons: { goal: "Vague", context: "Missing", constraints: "None", verification: "None", steps: "Big" },
      total: 5,
      improved_prompt: "Add a clear goal and the exact test command.",
      confidence: 0.8,
      model_used: "fake",
      disputed: false,
    },
    {
      id: "g2",
      prompt_index: 1,
      text: "Fix it",
      scores: { goal: 1, context: 0, constraints: 1, verification: 0, steps: 1 },
      reasons: { goal: "Vague", context: "Missing", constraints: "Loose", verification: "None", steps: "Big" },
      total: 3,
      improved_prompt: "Name the file, the current error and the expected result.",
      confidence: 0.8,
      model_used: "fake",
      disputed: false,
    },
    {
      id: "g3",
      prompt_index: 2,
      text: "Add tests",
      scores: { goal: 2, context: 2, constraints: 2, verification: 2, steps: 2 },
      reasons: { goal: "Clear", context: "Good", constraints: "Good", verification: "Good", steps: "Good" },
      total: 10,
      improved_prompt: "Keep this prompt as it is.",
      confidence: 0.9,
      model_used: "fake",
      disputed: false,
    },
  ],
  understanding: { score: 7, reason: "Explained the change.", model_used: "fake" },
  notes: null,
  model_used: "fake",
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { "content-type": "application/json" })
  response.end(JSON.stringify(body))
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return JSON.parse(Buffer.concat(chunks).toString("utf8"))
}

describe("Pendix MCP server", () => {
  let apiUrl = ""
  let server: Server | undefined
  const uploads: unknown[] = []

  beforeAll(async () => {
    server = createServer(async (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1")
      if (request.method === "POST" && url.pathname === "/consents/grading") {
        sendJson(response, 200, { ok: true })
        return
      }
      if (request.method === "POST" && url.pathname === "/sessions") {
        uploads.push(await readJson(request))
        sendJson(response, 201, { id: "remote-upload-1" })
        return
      }
      if (request.method === "GET" && url.pathname === "/me") {
        sendJson(response, 200, {
          id: "user-1",
          display_name: "Tomi Teen",
          email: "tomi@example.com",
          account_kind: "adult",
          status: "active",
          plan: "solo",
          credits: 7,
          teach_lock: "none",
          entitlements: entitlementsFor("solo"),
        })
        return
      }
      if (request.method === "GET" && url.pathname === "/sessions") {
        sendJson(response, 200, {
          sessions: [
            {
              id: "remote-1",
              project_title: "Demo Project",
              status: "graded",
              score: 8.4,
              understanding_score: 7,
              report_emailed: true,
              created_at: "2026-12-01T10:00:00.000Z",
            },
          ],
        })
        return
      }
      if (request.method === "GET" && url.pathname === "/sessions/remote-1") {
        sendJson(response, 200, report)
        return
      }
      sendJson(response, 404, { error: "not found" })
    })
    await new Promise<void>((resolve, reject) => {
      server!.once("error", reject)
      server!.listen(0, "127.0.0.1", () => resolve())
    })
    const address = server.address()
    if (!address || typeof address === "string") throw new Error("The fake API did not bind a port.")
    apiUrl = `http://127.0.0.1:${address.port}`
  })

  afterAll(async () => {
    for (const client of clients) await client.close()
    await new Promise<void>((resolve) => {
      if (!server) return resolve()
      server.close(() => resolve())
    })
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true })
  })

  test("lists all seven tools with input schemas", async () => {
    const client = await connect({
      PENDIX_MCP_TEST_API_URL: apiUrl,
      PENDIX_MCP_TEST_DATA_DIR: tempDir(),
      PENDIX_MCP_TEST_TOKEN: "test-token",
    })
    const { tools } = await client.listTools()
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "pendix_end_session",
      "pendix_last_report",
      "pendix_log_prompt",
      "pendix_log_turn",
      "pendix_start_session",
      "pendix_status",
      "pendix_teach_tip",
    ])
    for (const tool of tools) {
      expect(tool.inputSchema, tool.name).toBeTruthy()
      expect(tool.inputSchema.type, tool.name).toBe("object")
    }
    const start = tools.find((tool) => tool.name === "pendix_start_session")
    expect(start?.inputSchema.properties?.source).toMatchObject({
      enum: ["claude-code", "codex", "other"],
    })
  })

  test("runs a full session, uploads a redacted record and returns the latest report", async () => {
    const dir = tempDir()
    const client = await connect({
      PENDIX_MCP_TEST_API_URL: apiUrl,
      PENDIX_MCP_TEST_DATA_DIR: dir,
      PENDIX_MCP_TEST_TOKEN: "test-token",
      PENDIX_MCP_TEST_PLAN: "solo",
      PENDIX_MCP_TEST_CREDITS: "7",
    })

    const initial = textOf(await client.callTool({ name: "pendix_status", arguments: {} }))
    expect(initial).toContain("Tomi Teen")
    expect(initial).toContain("Plan: solo")
    expect(initial).toContain("Credits: 7")
    expect(initial).toContain("Recording: no")

    const started = textOf(
      await client.callTool({
        name: "pendix_start_session",
        arguments: { source: "claude-code", project: "MCP Demo" },
      }),
    )
    const sessionId = /Session started: ([0-9a-f-]{36})/.exec(started)?.[1]
    expect(sessionId).toBeTruthy()

    const recording = textOf(await client.callTool({ name: "pendix_status", arguments: {} }))
    expect(recording).toContain("Recording: yes")
    expect(recording).toContain("MCP Demo")

    const prompt = textOf(
      await client.callTool({
        name: "pendix_log_prompt",
        arguments: { session_id: sessionId, prompt: "Build auth for tomi@example.com" },
      }),
    )
    expect(prompt).toContain("Prompt logged.")
    expect(prompt).not.toContain("tomi@example.com")
    const localSession = readFileSync(path.join(dir, "sessions", `${sessionId}.jsonl`), "utf8")
    expect(localSession).toContain("[REDACTED:email]")
    expect(localSession).not.toContain("tomi@example.com")

    await client.callTool({
      name: "pendix_log_prompt",
      arguments: { session_id: sessionId, prompt: "Add tests for src/auth.ts" },
    })
    await client.callTool({
      name: "pendix_log_turn",
      arguments: {
        session_id: sessionId,
        summary: "Added login and tests.",
        files_changed: [{ path: "src/auth.ts", lines_added: 20, lines_removed: 2 }],
        tools_used: ["read", "edit", "edit"],
      },
    })
    const ended = textOf(
      await client.callTool({
        name: "pendix_end_session",
        arguments: { session_id: sessionId, grade: true },
      }),
    )
    expect(ended.toLowerCase()).toContain("uploaded")

    expect(uploads).toHaveLength(1)
    const uploaded = uploads[0] as {
      source: string
      local_session_id: string
      records: Array<{ type: string; text?: string; tools?: Record<string, number> }>
    }
    expect(uploaded.source).toBe("claude-code")
    expect(uploaded.local_session_id).toBe(sessionId)
    expect(uploaded.records.map((record) => record.type)).toEqual([
      "start",
      "prompt",
      "prompt",
      "turn",
      "end",
    ])
    expect(uploaded.records[1]?.text).toContain("[REDACTED:email]")
    expect(JSON.stringify(uploaded)).not.toContain("tomi@example.com")
    expect(uploaded.records[3]?.tools).toEqual({ read: 1, edit: 2 })

    const lastReport = textOf(await client.callTool({ name: "pendix_last_report", arguments: {} }))
    expect(lastReport).toContain("Demo Project")
    expect(lastReport).toContain("3/10")
    expect(lastReport).toContain("5/10")
    expect(lastReport).toContain("Name the file, the current error and the expected result.")
    expect(lastReport).toContain("Add a clear goal and the exact test command.")
    expect(lastReport.indexOf("3/10")).toBeLessThan(lastReport.indexOf("5/10"))

    const tip = textOf(
      await client.callTool({ name: "pendix_teach_tip", arguments: { topic: "verification" } }),
    )
    expect(tip.toLowerCase()).toContain("verification")
    expect(tip.toLowerCase()).toContain("test")
  })

  test("signed out: every tool returns the login message", async () => {
    const client = await connect({
      PENDIX_MCP_TEST_API_URL: apiUrl,
      PENDIX_MCP_TEST_DATA_DIR: tempDir(),
      PENDIX_MCP_TEST_TOKEN: "",
    })
    const sessionId = "00000000-0000-4000-8000-000000000001"
    const calls = [
      { name: "pendix_status", arguments: {} },
      { name: "pendix_start_session", arguments: { source: "other", project: "Demo" } },
      { name: "pendix_log_prompt", arguments: { session_id: sessionId, prompt: "Hello" } },
      {
        name: "pendix_log_turn",
        arguments: {
          session_id: sessionId,
          summary: "Worked",
          files_changed: [],
          tools_used: [],
        },
      },
      { name: "pendix_end_session", arguments: { session_id: sessionId, grade: false } },
      { name: "pendix_last_report", arguments: {} },
      { name: "pendix_teach_tip", arguments: { topic: "context" } },
    ]
    for (const call of calls) {
      const result = await client.callTool(call)
      expect(textOf(result), call.name).toContain("pendix login")
    }
  })

  test("the real `pendix mcp` entrypoint serves the same graded session flow", { timeout: 30_000 }, async () => {
    const root = tempDir()
    const configDir = path.join(root, "config")
    mkdirSync(configDir, { recursive: true, mode: 0o700 })
    writeFileSync(
      path.join(configDir, "auth.json"),
      `${JSON.stringify({
        device_token: "cli-mcp-test-token",
        device_name: "CLI MCP test",
        api_url: apiUrl,
      })}\n`,
      { mode: 0o600 },
    )

    const transport = new StdioClientTransport({
      command: "bun",
      args: [`--tsconfig-override=${tuiTsconfig}`, cliEntry, "mcp"],
      cwd: root,
      stderr: "pipe",
      env: env({
        HOME: root,
        OPENCODE_TEST_HOME: root,
        OPENCODE_CONFIG_DIR: configDir,
        OPENCODE_CONFIG_CONTENT: "{}",
        OPENCODE_DB: path.join(root, "opencode.db"),
        OPENCODE_DISABLE_FILEWATCHER: "true",
        OPENCODE_DISABLE_MODELS_FETCH: "true",
        PENDIX_API_URL: apiUrl,
        PENDIX_DISABLE_KEYCHAIN: "1",
        XDG_CACHE_HOME: path.join(root, "cache"),
        XDG_CONFIG_HOME: path.join(root, "xdg-config"),
        XDG_DATA_HOME: path.join(root, "data"),
        XDG_STATE_HOME: path.join(root, "state"),
      }),
    })
    const client = new Client({ name: "pendix-cli-test", version: "1.0.0" })
    transport.stderr?.on("data", (chunk) => {
      console.error(`[pendix mcp] ${String(chunk)}`)
    })
    await client.connect(transport)
    clients.push(client)

    const { tools } = await client.listTools()
    expect(tools).toHaveLength(7)
    const status = textOf(await client.callTool({ name: "pendix_status", arguments: {} }))
    expect(status).toContain("Tomi Teen")
    expect(status).toContain("Plan: solo")

    const before = uploads.length
    const started = textOf(
      await client.callTool({
        name: "pendix_start_session",
        arguments: { source: "codex", project: "CLI MCP Demo" },
      }),
    )
    const sessionId = /Session started: ([0-9a-f-]{36})/.exec(started)?.[1]
    expect(sessionId).toBeTruthy()
    await client.callTool({
      name: "pendix_log_prompt",
      arguments: { session_id: sessionId, prompt: "Add a test for src/cli.ts" },
    })
    await client.callTool({
      name: "pendix_log_turn",
      arguments: {
        session_id: sessionId,
        summary: "Added the test.",
        files_changed: ["src/cli.ts"],
        tools_used: ["edit"],
      },
    })
    const ended = textOf(
      await client.callTool({
        name: "pendix_end_session",
        arguments: { session_id: sessionId, grade: true },
      }),
    )
    expect(ended.toLowerCase()).toContain("uploaded")
    expect(uploads.length).toBe(before + 1)
    expect((uploads.at(-1) as { source: string }).source).toBe("codex")
  })

  test("free users get a friendly upgrade note from pendix_teach_tip", async () => {
    const client = await connect({
      PENDIX_MCP_TEST_API_URL: apiUrl,
      PENDIX_MCP_TEST_DATA_DIR: tempDir(),
      PENDIX_MCP_TEST_TOKEN: "test-token",
      PENDIX_MCP_TEST_PLAN: "free",
    })
    const tip = textOf(
      await client.callTool({ name: "pendix_teach_tip", arguments: { topic: "goal" } }),
    )
    expect(tip).toContain("Solo")
    expect(tip.toLowerCase()).toContain("upgrade")
  })
})
