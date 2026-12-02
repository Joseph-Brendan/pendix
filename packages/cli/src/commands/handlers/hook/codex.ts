import { readFile, rm } from "node:fs/promises"
import path from "node:path"
import {
  handleClaudeCodeHook,
  processCodexHook,
  type HookPayload,
} from "@pendix/mcp"
import { createRecorderStateStore } from "@pendix/recorder"
import { resolvePendixApiUrl } from "@pendix/shared/urls"
import { Global } from "@pendix/util/global"
import { Effect, Option } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { hookAuth, readStdin } from "./shared"

export default Runtime.handler(
  Commands.commands.hook.commands.codex,
  Effect.fn("cli.hook.codex")(function* (input) {
    const global = yield* Global.Service
    const spool = Option.getOrUndefined(input.process)

    if (!spool) {
      const raw = yield* Effect.promise(readStdin)
      yield* Effect.promise(async () => {
        try {
          await handleClaudeCodeHook(raw, { spoolDir: path.join(global.state, "hooks") })
        } catch {
          // Hooks must never block Codex.
        }
        process.exit(0)
      })
      return
    }

    yield* Effect.promise(async () => {
      try {
        const raw = await readFile(spool, "utf8")
        await rm(spool, { force: true })
        const payload: unknown = JSON.parse(raw)
        await processCodexHook(payload as HookPayload, {
          dataDir: global.data,
          stateStore: createRecorderStateStore(global.data),
          apiUrl: resolvePendixApiUrl(),
          getAuth: hookAuth(global.config),
        })
      } catch {
        // The foreground hook already exited. A background failure must stay silent.
      }
    })
  }),
)
