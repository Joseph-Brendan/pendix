import { Hono } from "hono"

export interface ReleaseInfo {
  readonly version: string
  readonly tag: string
  readonly url: string
  readonly published_at: string | null
}

export type ReleaseFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface ReleaseFeedOptions {
  readonly fetch?: ReleaseFetch
  readonly now?: () => number
  readonly cacheTtlMs?: number
  readonly repository?: string
  readonly token?: string
}

interface CacheEntry {
  readonly expiresAt: number
  readonly value: ReleaseInfo
}

const versionPattern = /^v?([0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?)$/

export function createReleaseRoutes(options: ReleaseFeedOptions = {}) {
  const app = new Hono()
  const fetchFn = options.fetch ?? fetch
  const now = options.now ?? (() => Date.now())
  const ttlMs = options.cacheTtlMs ?? 5 * 60_000
  const repository = options.repository ?? "Joseph-Brendan/pendix"
  let cached: CacheEntry | undefined
  let pending: Promise<ReleaseInfo> | undefined

  async function load(): Promise<ReleaseInfo> {
    const token = options.token ?? process.env.GITHUB_TOKEN
    const response = await fetchFn(`https://api.github.com/repos/${repository}/releases/latest`, {
      headers: {
        accept: "application/vnd.github+json",
        "user-agent": "pendix-cloud",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(5_000),
    })
    if (!response.ok) throw new Error(`GitHub returned ${response.status}`)
    const value = (await response.json()) as Record<string, unknown>
    const tag = typeof value.tag_name === "string" ? value.tag_name : undefined
    const match = tag?.match(versionPattern)
    if (!tag || !match) throw new Error("GitHub returned a release without a valid tag")
    return {
      version: match[1]!,
      tag,
      url: typeof value.html_url === "string" ? value.html_url : `https://github.com/${repository}/releases/tag/${tag}`,
      published_at: typeof value.published_at === "string" ? value.published_at : null,
    }
  }

  app.get("/releases/latest", async (c) => {
    const current = now()
    if (cached && cached.expiresAt > current) {
      c.header("cache-control", `public, max-age=${Math.floor(ttlMs / 1000)}`)
      return c.json(cached.value)
    }

    try {
      pending ??= load().finally(() => {
        pending = undefined
      })
      const value = await pending
      cached = { value, expiresAt: now() + ttlMs }
      c.header("cache-control", `public, max-age=${Math.floor(ttlMs / 1000)}`)
      return c.json(value)
    } catch {
      if (cached) {
        c.header("cache-control", "public, max-age=60")
        return c.json(cached.value)
      }
      return c.json(
        {
          error: {
            code: "RELEASE_FEED_UNAVAILABLE",
            message: "Could not read the latest Pendix release.",
          },
        },
        503,
      )
    }
  })

  return app
}
