import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import {
  createRecorderStateStore,
  readSessionRecords,
  sessionFilePath,
  GRADING_CONSENT_VERSION,
} from "@pendix/recorder"
import { entitlementsFor } from "@pendix/shared/plans"
import { afterAll, describe, expect, test } from "vitest"
import {
  connectClaudeCode,
  connectCodex,
  disconnectClaudeCode,
  disconnectCodex,
  handleClaudeCodeHook,
  processClaudeCodeHook,
  processCodexHook,
} from "../src/integrations.js"

const dirs: string[] = []

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "pendix-integrations-"))
  dirs.push(dir)
  return dir
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

function write(filePath: string, content: string): void {
  mkdirSync(path.dirname(filePath), { recursive: true })
  writeFileSync(filePath, content)
}

function read(filePath: string): string {
  return readFileSync(filePath, "utf8")
}

function account() {
  return {
    signedIn: true as const,
    token: "test-token",
    account: {
      display_name: "Tomi Teen",
      plan: "solo" as const,
      credits: 7,
      entitlements: entitlementsFor("solo"),
      offline: false,
    },
  }
}

function fakeApi() {
  const uploads: Array<Record<string, unknown>> = []
  const fetchFn = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url.endsWith("/consents/grading")) return new Response(JSON.stringify({ ok: true }), { status: 200 })
    if (init?.method === "POST" && url.endsWith("/sessions")) {
      uploads.push(JSON.parse(String(init.body)) as Record<string, unknown>)
      return new Response(JSON.stringify({ id: `remote-${uploads.length}` }), { status: 201 })
    }
    return new Response("not found", { status: 404 })
  }
  return { uploads, fetchFn }
}

describe("Claude Code hooks", () => {
  test("sample hook JSON for each event produces the right recorder entries", async () => {
    const dataDir = tempDir()
    const transcriptPath = path.join(dataDir, "transcript.jsonl")
    write(
      transcriptPath,
      [
        {
          type: "user",
          message: { role: "user", content: [{ type: "text", text: "Add a test" }] },
        },
        {
          type: "assistant",
          message: {
            content: [
              {
                type: "tool_use",
                id: "tool-1",
                name: "Edit",
                input: { file_path: "/repo/src/app.ts" },
              },
            ],
          },
        },
        {
          type: "user",
          message: {
            content: [{ type: "tool_result", tool_use_id: "tool-1", is_error: true }],
          },
        },
        {
          type: "assistant",
          message: { content: [{ type: "text", text: "Done." }] },
        },
      ]
        .map((line) => JSON.stringify(line))
        .join("\n"),
    )
    const stateStore = createRecorderStateStore(dataDir)
    const deps = {
      dataDir,
      stateStore,
      apiUrl: "http://127.0.0.1:1",
      getAuth: async () => ({ signedIn: false as const, message: "Not signed in." }),
    }

    await processClaudeCodeHook(
      {
        session_id: "claude-session-1",
        cwd: "/repo",
        hook_event_name: "UserPromptSubmit",
        prompt: "Build auth for tomi@example.com",
      },
      deps,
    )
    let records = await readSessionRecords(sessionFilePath(dataDir, "claude-session-1"))
    expect(records.map((record) => record.type)).toEqual(["start", "prompt"])
    expect(records[1]?.type === "prompt" ? records[1].text : "").toContain("[REDACTED:email]")

    await processClaudeCodeHook(
      {
        session_id: "claude-session-1",
        cwd: "/repo",
        transcript_path: transcriptPath,
        hook_event_name: "Stop",
        last_assistant_message: "Done.",
      },
      deps,
    )
    records = await readSessionRecords(sessionFilePath(dataDir, "claude-session-1"))
    const turn = records.find((record) => record.type === "turn")
    expect(turn).toMatchObject({
      type: "turn",
      tools: { Edit: 1 },
      files_changed: [{ path: "src/app.ts", lines_added: 0, lines_removed: 0 }],
      commands: [],
      errored: true,
      reply_preview: "Done.",
    })

    await processClaudeCodeHook(
      {
        session_id: "claude-session-1",
        cwd: "/repo",
        hook_event_name: "SessionEnd",
        reason: "other",
      },
      deps,
    )
    records = await readSessionRecords(sessionFilePath(dataDir, "claude-session-1"))
    expect(records.map((record) => record.type)).toEqual(["start", "prompt", "turn", "end"])
    expect(records.filter((record) => record.type === "start")).toHaveLength(1)
  })

  test("the foreground hook returns within 300 ms while the API is slow", async () => {
    const dataDir = tempDir()
    const spoolDir = path.join(dataDir, "spool")
    const stateStore = createRecorderStateStore(dataDir)
    stateStore.save({
      ...stateStore.load(),
      grading_consent: {
        granted: true,
        version: GRADING_CONSENT_VERSION,
        granted_at: new Date(0).toISOString(),
        synced: true,
      },
    })
    const payload = {
      session_id: "slow-session",
      cwd: "/repo",
      hook_event_name: "SessionEnd",
      reason: "other",
    }
    const slowFetch = () => new Promise<Response>(() => {})
    let spawned = 0

    const started = performance.now()
    await handleClaudeCodeHook(JSON.stringify(payload), {
      spoolDir,
      spawnBackground: () => {
        spawned += 1
        void processClaudeCodeHook(payload, {
          dataDir,
          stateStore,
          apiUrl: "http://127.0.0.1:1",
          getAuth: async () => account(),
          fetchFn: slowFetch,
        })
      },
    })
    const elapsed = performance.now() - started

    expect(elapsed).toBeLessThan(300)
    expect(spawned).toBe(1)
  })

  test("subscriber sessions from Claude Code and Codex upload with their source tags", async () => {
    const dataDir = tempDir()
    const stateStore = createRecorderStateStore(dataDir)
    stateStore.save({
      ...stateStore.load(),
      grading_consent: {
        granted: true,
        version: GRADING_CONSENT_VERSION,
        granted_at: new Date(0).toISOString(),
        synced: true,
      },
    })
    const api = fakeApi()
    const deps = {
      dataDir,
      stateStore,
      apiUrl: "http://127.0.0.1:1",
      getAuth: async () => account(),
      fetchFn: api.fetchFn,
    }

    await processClaudeCodeHook(
      {
        session_id: "claude-graded",
        cwd: "/repo",
        hook_event_name: "UserPromptSubmit",
        prompt: "Add a test",
      },
      deps,
    )
    await processClaudeCodeHook(
      { session_id: "claude-graded", cwd: "/repo", hook_event_name: "SessionEnd", reason: "other" },
      deps,
    )
    await processCodexHook(
      {
        session_id: "codex-graded",
        cwd: "/repo",
        hook_event_name: "UserPromptSubmit",
        prompt: "Add a test",
      },
      deps,
    )
    await processCodexHook(
      { session_id: "codex-graded", cwd: "/repo", hook_event_name: "SessionEnd", reason: "other" },
      deps,
    )

    expect(api.uploads).toHaveLength(2)
    expect(api.uploads[0]?.source).toBe("claude-code")
    expect(api.uploads[1]?.source).toBe("codex")
  })

  test("credit users only auto-grade when the always-grade setting is on", async () => {
    const dataDir = tempDir()
    const stateStore = createRecorderStateStore(dataDir)
    stateStore.save({
      ...stateStore.load(),
      grading_consent: {
        granted: true,
        version: GRADING_CONSENT_VERSION,
        granted_at: new Date(0).toISOString(),
        synced: true,
      },
    })
    const api = fakeApi()
    const deps = {
      dataDir,
      stateStore,
      apiUrl: "http://127.0.0.1:1",
      getAuth: async () => ({
        signedIn: true as const,
        token: "credit-token",
        account: {
          display_name: "Credit Learner",
          plan: "free" as const,
          credits: 1,
          entitlements: entitlementsFor("free"),
          offline: false,
        },
      }),
      fetchFn: api.fetchFn,
    }

    await processClaudeCodeHook(
      {
        session_id: "credit-off",
        cwd: "/repo",
        hook_event_name: "UserPromptSubmit",
        prompt: "Add a test",
      },
      deps,
    )
    await processClaudeCodeHook(
      { session_id: "credit-off", cwd: "/repo", hook_event_name: "SessionEnd", reason: "other" },
      deps,
    )
    expect(api.uploads).toHaveLength(0)

    await processClaudeCodeHook(
      {
        session_id: "credit-on",
        cwd: "/repo",
        hook_event_name: "UserPromptSubmit",
        prompt: "Add a test",
      },
      deps,
    )
    stateStore.save({
      ...stateStore.load(),
      always_grade_claude_code: true,
    })
    await processClaudeCodeHook(
      { session_id: "credit-on", cwd: "/repo", hook_event_name: "SessionEnd", reason: "other" },
      deps,
    )
    expect(api.uploads).toHaveLength(1)
    expect(api.uploads[0]?.source).toBe("claude-code")
  })

  test("connect twice adds nothing twice and disconnect restores byte-identical files", async () => {
    const home = tempDir()
    const settingsPath = path.join(home, ".claude", "settings.json")
    const claudeJsonPath = path.join(home, ".claude.json")
    const codexHome = path.join(home, ".codex")
    const configPath = path.join(codexHome, "config.toml")
    const hooksPath = path.join(codexHome, "hooks.json")
    const settingsBefore = '{"theme":"dark","hooks":{"Stop":[{"hooks":[{"type":"command","command":"echo keep"}]}]}}\n'
    const claudeJsonBefore = '{"projects":{"/repo":{"hasTrustDialogAccepted":true}}}\n'
    const configBefore = 'model = "gpt-6"\n\n[features]\nhooks = true\n'
    write(settingsPath, settingsBefore)
    write(claudeJsonPath, claudeJsonBefore)
    write(configPath, configBefore)

    let output = ""
    await connectClaudeCode({ home, write: (text) => (output += text) })
    await connectClaudeCode({ home, write: (text) => (output += text) })
    expect(read(settingsPath)).toContain("pendix hook claude-code")
    expect(read(claudeJsonPath)).toContain('"mcpServers"')
    expect(read(claudeJsonPath)).toContain('"pendix"')
    const settingsAfterFirst = read(settingsPath)
    const claudeJsonAfterFirst = read(claudeJsonPath)
    expect(settingsAfterFirst).toContain("echo keep")
    expect(output.toLowerCase()).toContain("claude code")

    await connectCodex({ home, write: (text) => (output += text) })
    await connectCodex({ home, write: (text) => (output += text) })
    expect(read(configPath)).toContain("[mcp_servers.pendix]")
    expect(read(configPath)).toContain('command = "pendix"')
    expect(read(hooksPath)).toContain("pendix hook codex")
    const configAfterFirst = read(configPath)
    const hooksAfterFirst = read(hooksPath)
    expect(read(configPath)).toBe(configAfterFirst)
    expect(read(hooksPath)).toBe(hooksAfterFirst)
    expect(settingsAfterFirst).toBe(read(settingsPath))
    expect(claudeJsonAfterFirst).toBe(read(claudeJsonPath))

    await disconnectClaudeCode({ home, write: (text) => (output += text) })
    await disconnectCodex({ home, write: (text) => (output += text) })
    expect(read(settingsPath)).toBe(settingsBefore)
    expect(read(claudeJsonPath)).toBe(claudeJsonBefore)
    expect(read(configPath)).toBe(configBefore)
    expect(existsSync(hooksPath)).toBe(false)
  })

  test("Codex without hooks gets the instructions block, the warning and exact restore", async () => {
    const home = tempDir()
    const configPath = path.join(home, ".codex", "config.toml")
    const instructionsPath = path.join(home, ".codex", "AGENTS.md")
    const hooksPath = path.join(home, ".codex", "hooks.json")
    const configBefore = '[features]\nhooks = false\n\nmodel = "gpt-6"\n'
    write(configPath, configBefore)

    let output = ""
    await connectCodex({ home, write: (text) => (output += text) })

    expect(read(configPath)).toContain("[mcp_servers.pendix]")
    expect(existsSync(hooksPath)).toBe(false)
    const instructions = read(instructionsPath)
    expect(instructions).toContain("pendix_start_session")
    expect(instructions).toContain("pendix_log_prompt")
    expect(instructions).toContain("pendix_end_session")
    expect(instructions.toLowerCase()).toContain("less reliable than hooks")
    expect(instructions).toContain("Teach mode is only in Pendix itself")
    expect(output.toLowerCase()).toContain("less reliable than hooks")

    await disconnectCodex({ home, write: () => {} })
    expect(read(configPath)).toBe(configBefore)
    expect(existsSync(instructionsPath)).toBe(false)
  })
})
