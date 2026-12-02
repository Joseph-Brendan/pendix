import { connectCodex } from "@pendix/mcp"
import { Global } from "@pendix/util/global"
import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"

export default Runtime.handler(
  Commands.commands.connect.commands.codex,
  Effect.fn("cli.connect.codex")(function* () {
    const global = yield* Global.Service
    yield* Effect.promise(() =>
      connectCodex({
        home: global.home,
        write: (text) => process.stdout.write(text),
      }),
    )
  }),
)
