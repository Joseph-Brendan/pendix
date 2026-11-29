import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { createSessionRecorder, type RecorderRecord } from "../../packages/recorder/src/index.js"

const dirs: string[] = []
async function temp() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "c5-recorder-"))
  dirs.push(dir)
  return dir
}
afterEach(async () => {
  while (dirs.length > 0) await rm(dirs.pop()!, { recursive: true, force: true })
})

async function readRecords(filePath: string): Promise<RecorderRecord[]> {
  return (await readFile(filePath, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as RecorderRecord)
}

function create(recorder: ReturnType<typeof createSessionRecorder>, sessionId: string) {
  recorder.handleEngineEvent({
    type: "session.created",
    data: { sessionID: sessionId, location: { directory: "/tmp/c5-app" } },
  })
}

describe("C5: recorder edge cases", () => {
  it("records a session with zero prompts without crashing", async () => {
    const dataDir = await temp()
    const recorder = createSessionRecorder({ dataDir })
    create(recorder, "c5-zero")
    recorder.endSession("c5-zero", "quit")
    await recorder.flush()
    const records = await readRecords(recorder.filePathFor("c5-zero"))
    expect(records.map((record) => record.type)).toEqual(["start", "end"])
  })

  it("keeps a 1 MB prompt and every Unicode script and emoji intact", async () => {
    const dataDir = await temp()
    const recorder = createSessionRecorder({ dataDir })
    create(recorder, "c5-unicode")
    const text = `${"a".repeat(1024 * 1024)} English Ελληνικά العربية 中文 日本語 हिन्दी русский 😀🚀👩🏽‍💻`
    recorder.handleEngineEvent({
      type: "session.inbox.enqueued",
      data: { sessionID: "c5-unicode", item: { type: "user", payload: { text } } },
    })
    recorder.endSession("c5-unicode", "quit")
    await recorder.flush()
    const records = await readRecords(recorder.filePathFor("c5-unicode"))
    const prompt = records.find((record) => record.type === "prompt")
    expect(prompt?.type === "prompt" && prompt.text).toBe(text)
  })

  it("records 5,000 prompts without losing one", async () => {
    const dataDir = await temp()
    const recorder = createSessionRecorder({ dataDir })
    create(recorder, "c5-many")
    for (let index = 0; index < 5_000; index += 1) {
      recorder.handleEngineEvent({
        type: "session.inbox.enqueued",
        data: {
          sessionID: "c5-many",
          item: { type: "user", payload: { text: `prompt ${index}` } },
        },
      })
    }
    recorder.endSession("c5-many", "quit")
    await recorder.flush()
    const records = await readRecords(recorder.filePathFor("c5-many"))
    expect(records.filter((record) => record.type === "prompt")).toHaveLength(5_000)
  })
})
