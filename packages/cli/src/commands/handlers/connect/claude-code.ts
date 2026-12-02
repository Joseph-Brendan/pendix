import { connectClaudeCode } from "@pendix/mcp"
import { Global } from "@pendix/util/global"
import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"

export default Runtime.handler(
  Commands.commands.connect.commands["claude-code"],
  Effect.fn("cli.connect.claude-code")(function* () {
    const global = yield* Global.Service
    yield* Effect.promise(() =>
      connectClaudeCode({
        home: global.home,
        write: (text) => process.stdout.write(text),
      }),
    )
  }),
)
