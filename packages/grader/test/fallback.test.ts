import type { RecorderRecord } from "@pendix/recorder"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  FakeModel,
  classifyProviderError,
  getFallbackCounts,
  gradeSession,
  resetFallbackCounts,
} from "../src/index.js"

function records(): RecorderRecord[] {
  const sessionId = "fallback-session"
  const base = new Date("2026-11-30T10:00:00.000Z").getTime()
  return [
    {
      type: "start",
      session_id: sessionId,
      time: new Date(base).toISOString(),
      project_name: "fallback-app",
      provider: "google",
      model: "gemini-2.5-pro",
      teach_mode: false,
    },
    {
      type: "prompt",
      session_id: sessionId,
      time: new Date(base + 1000).toISOString(),
      text: "Add validation to src/app.ts and run the tests.",
      files: ["src/app.ts"],
    },
    {
      type: "prompt",
      session_id: sessionId,
      time: new Date(base + 2000).toISOString(),
      text: "Add a unit test for the validation in test/app.test.ts.",
      files: ["test/app.test.ts"],
    },
    {
      type: "end",
      session_id: sessionId,
      time: new Date(base + 3000).toISOString(),
      reason: "quit",
    },
  ]
}

describe("grader fail-fast provider errors", () => {
  beforeEach(() => {
    resetFallbackCounts()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it("classifies quota, rate-limit, billing and authentication errors", () => {
    expect(classifyProviderError({ statusCode: 429, message: "quota exceeded" })).toBe("quota")
    expect(classifyProviderError({ statusCode: 429, message: "rate limit exceeded" })).toBe("rate_limit")
    expect(classifyProviderError({ statusCode: 402, message: "billing required" })).toBe("billing")
    expect(classifyProviderError({ statusCode: 401, message: "unauthorized" })).toBe("authentication")
    expect(classifyProviderError({ statusCode: 500, message: "server error" })).toBeUndefined()
  })

  it("goes to the fallback on a quota error with no retry and no timeout wait", async () => {
    const primary = new FakeModel({
      onGenerate: () => {
        throw Object.assign(new Error("quota exceeded for this key"), {
          statusCode: 429,
          responseBody: "quota exceeded",
        })
      },
    })
    const fallback = new FakeModel()
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})

    const result = await gradeSession(records(), "credit", {
      modelFactory: (spec) =>
        spec.provider === "deepseek" ? primary.asLanguageModel(spec) : fallback.asLanguageModel(spec),
    })

    expect(primary.calls, "a quota error must not be retried").toHaveLength(1)
    expect(fallback.calls.length, "the fallback must be used").toBeGreaterThan(0)
    expect(result.prompts).toHaveLength(2)
    expect(result.model_used.provider).toBe("google")
    expect(getFallbackCounts().deepseek).toBe(1)
    expect(warn).toHaveBeenCalledTimes(1)
    const warning = String(warn.mock.calls[0]![0])
    expect(warning).toContain("provider=deepseek")
    expect(warning).toContain("model=deepseek-flash")
    expect(warning).toContain("reason=quota")
    expect(warning).not.toMatch(/sk-|api[_-]?key/i)
  })
})
