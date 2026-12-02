import { createAuthStorage } from "../../../pendix-auth/storage"
import { whoamiPendix } from "../../../pendix-auth/client"
import type { PendixMcpAuth } from "@pendix/mcp"

const AUTH_CACHE_MS = 30_000

export async function readStdin(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString("utf8")
}

export function hookAuth(configDir: string): (force?: boolean) => Promise<PendixMcpAuth> {
  const storage = createAuthStorage({ configDir })
  let cached: { readonly at: number; readonly auth: PendixMcpAuth } | undefined
  return async (force = false) => {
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
            message: result.signedIn ? "Not signed in. Run `pendix login` to sign in." : result.message,
          }
    cached = { at: Date.now(), auth }
    return auth
  }
}
