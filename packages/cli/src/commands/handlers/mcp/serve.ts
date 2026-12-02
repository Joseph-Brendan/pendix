import { createRecorderStateStore } from "@pendix/recorder"
import { resolvePendixApiUrl } from "@pendix/shared/urls"
import { Global } from "@pendix/util/global"
import { Effect } from "effect"
import { servePendixMcp, type PendixMcpAuth } from "@pendix/mcp"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { whoamiPendix } from "../../../pendix-auth/client"
import { createAuthStorage } from "../../../pendix-auth/storage"

const AUTH_CACHE_MS = 30_000

export default Runtime.handler(
  Commands.commands.mcp,
  Effect.fn("cli.mcp.serve")(function* () {
    const global = yield* Global.Service
    const storage = createAuthStorage({ configDir: global.config })
    let cached: { readonly at: number; readonly auth: PendixMcpAuth } | undefined

    const getAuth = async (force = false): Promise<PendixMcpAuth> => {
      if (!force && cached && Date.now() - cached.at < AUTH_CACHE_MS) return cached.auth
      const result = await whoamiPendix({ storage })
      const token = storage.loadToken()
      const auth: PendixMcpAuth =
        result.signedIn && token
          ? {
              signedIn: true,
              token: token.device_token,
              account: {
                display_name: result.account.display_name,
                plan: result.account.plan,
                credits: result.account.credits,
                entitlements: result.account.entitlements,
                offline: result.offline,
              },
            }
          : {
              signedIn: false,
              message: result.signedIn
                ? "Not signed in. Run `pendix login` to sign in."
                : result.message,
            }
      cached = { at: Date.now(), auth }
      return auth
    }

    yield* Effect.promise(() =>
      servePendixMcp({
        dataDir: global.data,
        apiUrl: resolvePendixApiUrl(),
        projectDir: process.cwd(),
        stateStore: createRecorderStateStore(global.data),
        getAuth,
      }),
    )
  }),
)
