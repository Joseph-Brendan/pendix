#!/usr/bin/env bun

import { readdirSync } from "node:fs"
import path from "node:path"

export interface PackageTarball {
  readonly name: string
  readonly version: string
  readonly file: string
}

export interface PublishResult {
  readonly published: string[]
  readonly skipped: string[]
}

export interface PublishCommandOptions {
  readonly provenance?: boolean
  readonly registry?: string
  readonly fetchTimeoutMs?: number
}

export interface PublishErrorClassification {
  readonly retryable: boolean
  readonly code: "401" | "402" | "403" | "EOTP" | "429" | "5xx" | "network" | "other"
  readonly message: string
}

interface PublishOptions {
  readonly version: string
  readonly distTag: "next" | "latest"
  readonly packages: readonly PackageTarball[]
  readonly top: PackageTarball
  readonly versionExists: (name: string, version: string) => Promise<boolean>
  readonly publish: (item: PackageTarball, distTag: "next" | "latest") => Promise<void>
  readonly maxRetries?: number
  readonly baseBackoffMs?: number
  readonly sleep?: (ms: number) => Promise<void>
  readonly log?: (message: string) => void
}

const DEFAULT_FETCH_TIMEOUT_MS = 600_000
const DEFAULT_MAX_RETRIES = 3
const DEFAULT_BASE_BACKOFF_MS = 5_000

export function publishArgs(
  file: string,
  distTag: "next" | "latest",
  options: PublishCommandOptions = {},
): string[] {
  const timeout = options.fetchTimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS
  const args = [
    "npm",
    "publish",
    file,
    "--access",
    "public",
    "--tag",
    distTag,
    `--fetch-timeout=${timeout}`,
    "--fetch-retry-mintimeout=20000",
    "--fetch-retry-maxtimeout=120000",
    "--fetch-retries=3",
  ]
  if (options.registry) {
    args.push(`--registry=${options.registry}`)
  } else if (options.provenance) {
    args.push("--provenance")
  }
  return args
}

export function viewArgs(
  name: string,
  version: string,
  options: { readonly registry?: string } = {},
): string[] {
  const args = ["npm", "view", `${name}@${version}`, "version", "--prefer-online"]
  if (options.registry) args.push(`--registry=${options.registry}`)
  return args
}

export function classifyPublishError(output: string): PublishErrorClassification {
  const text = output || ""

  if (/\bEOTP\b/i.test(text) || /one-time password/i.test(text)) {
    return {
      retryable: false,
      code: "EOTP",
      message:
        "npm requested a one-time password (EOTP). On npmjs.com, generate a Granular Access Token with 'Bypass two-factor authentication (2FA)' enabled for CI publishing (or configure npm Trusted Publishing) and update the NPM_TOKEN secret.",
    }
  }
  if (/\bE401\b/i.test(text) || /\b401\s+Unauthorized\b/i.test(text)) {
    return {
      retryable: false,
      code: "401",
      message:
        "npm rejected authentication (HTTP 401). On npmjs.com, create a valid Granular Access Token with Read and write access to pendix and @pendix/* and update the NPM_TOKEN secret.",
    }
  }
  if (/\bE402\b/i.test(text) || /\b402\s+Payment Required\b/i.test(text)) {
    return {
      retryable: false,
      code: "402",
      message:
        "npm returned HTTP 402 Payment Required. Confirm --access public is set for scoped @pendix/* packages and check the @pendix organisation settings on npmjs.com.",
    }
  }
  if (/\bE403\b/i.test(text) || /\b403\s+Forbidden\b/i.test(text)) {
    return {
      retryable: false,
      code: "403",
      message:
        "npm denied publish permission (HTTP 403). On npmjs.com, confirm the Granular Access Token grants Read and write access to pendix and every @pendix/* package, with Bypass 2FA enabled if 2FA is required.",
    }
  }
  if (/\bE429\b/i.test(text) || /\b429\b.*too many requests/i.test(text) || /too many requests/i.test(text)) {
    return {
      retryable: true,
      code: "429",
      message: "npm rate limited the publish request (HTTP 429).",
    }
  }
  if (/\bE5\d{2}\b/i.test(text) || /\b5\d{2}\s+(?:Internal Server Error|Bad Gateway|Service Unavailable|Gateway Timeout)/i.test(text) || /status\s+code\s+5\d{2}/i.test(text)) {
    return {
      retryable: true,
      code: "5xx",
      message: "npm registry returned a temporary 5xx server error.",
    }
  }
  if (
    /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|EPIPE|ECONNABORTED|ENETUNREACH|ERR_SOCKET_TIMEOUT)\b/i.test(
      text,
    ) ||
    /socket hang up|fetch failed|network timeout|network error/i.test(text)
  ) {
    return {
      retryable: true,
      code: "network",
      message: "Network error while uploading package to npm.",
    }
  }

  return {
    retryable: false,
    code: "other",
    message: text.trim() || "npm publish failed with an unknown error.",
  }
}

export async function publishNpmPackages(options: PublishOptions): Promise<PublishResult> {
  const log = options.log ?? ((message: string) => console.log(message))
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES
  const baseBackoffMs = options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS
  const published: string[] = []
  const skipped: string[] = []

  async function publishOne(item: PackageTarball): Promise<void> {
    if (await options.versionExists(item.name, options.version)) {
      log(`${item.name}@${options.version} is already published`)
      skipped.push(item.name)
      return
    }

    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      if (attempt === 0) {
        log(`Publishing ${item.name}@${options.version} with tag ${options.distTag}`)
      } else {
        if (await options.versionExists(item.name, options.version)) {
          log(`${item.name}@${options.version} became visible after previous upload error; continuing`)
          published.push(item.name)
          return
        }
        log(`Retrying ${item.name}@${options.version} (retry ${attempt}/${maxRetries})`)
      }

      try {
        await options.publish(item, options.distTag)
        published.push(item.name)
        return
      } catch (error) {
        const raw = error instanceof Error ? error.message : String(error)
        const classified = classifyPublishError(raw)
        if (!classified.retryable) {
          throw new Error(`npm publish failed for ${item.name}@${item.version}: ${classified.message}\n${raw}`)
        }
        if (attempt === maxRetries) {
          throw new Error(
            `npm publish failed for ${item.name}@${item.version} after ${maxRetries} retries: ${classified.message}\n${raw}`,
          )
        }
        const delayMs = baseBackoffMs * 2 ** attempt
        log(
          `${classified.message} Waiting ${Math.round(delayMs / 1000)}s before retry ${attempt + 1}/${maxRetries} for ${item.name}@${item.version}`,
        )
        await sleep(delayMs)
      }
    }
  }

  for (const item of options.packages) await publishOne(item)
  await publishOne(options.top)
  return { published, skipped }
}

function readPackage(file: string, version: string): PackageTarball {
  const result = Bun.spawnSync(["tar", "-xOf", file, "package/package.json"], {
    stdout: "pipe",
    stderr: "pipe",
  })
  if (result.exitCode !== 0) {
    throw new Error(`Could not read package.json from ${file}: ${result.stderr.toString().trim()}`)
  }
  const manifest = JSON.parse(result.stdout.toString()) as { name?: unknown; version?: unknown }
  if (typeof manifest.name !== "string" || typeof manifest.version !== "string") {
    throw new Error(`${file} has no package name or version`)
  }
  if (manifest.version !== version) {
    throw new Error(`${file} is ${manifest.version}, expected ${version}`)
  }
  return { name: manifest.name, version: manifest.version, file }
}

async function runNpmPublish(args: string[]): Promise<void> {
  const proc = Bun.spawn(args, {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  })

  const chunks: string[] = []
  async function pump(stream: ReadableStream<Uint8Array>, target: NodeJS.WriteStream) {
    const decoder = new TextDecoder()
    for await (const chunk of stream) {
      const text = decoder.decode(chunk, { stream: true })
      chunks.push(text)
      target.write(text)
    }
  }

  await Promise.all([pump(proc.stdout, process.stdout), pump(proc.stderr, process.stderr)])
  const exitCode = await proc.exited
  if (exitCode !== 0) {
    throw new Error(chunks.join("").trim() || `npm publish exited with code ${exitCode}`)
  }
}

async function main() {
  const positional: string[] = []
  let provenance = false
  let registry: string | undefined

  const argv = Bun.argv.slice(2)
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === "--provenance") {
      provenance = true
    } else if (arg === "--no-provenance") {
      provenance = false
    } else if (arg === "--registry" && argv[i + 1]) {
      registry = argv[i + 1]!
      i += 1
    } else if (arg.startsWith("--registry=")) {
      registry = arg.slice("--registry=".length)
    } else {
      positional.push(arg)
    }
  }

  const [directory, version, distTag] = positional
  if (!directory || !version || (distTag !== "next" && distTag !== "latest")) {
    console.error(
      "Usage: bun run scripts/publish-npm.ts <npm-dir> <version> <next|latest> [--provenance] [--registry <url>]",
    )
    process.exit(1)
  }

  const files = readdirSync(directory)
    .filter((file) => file.endsWith(".tgz"))
    .sort()
    .map((file) => path.join(directory, file))
  if (files.length === 0) throw new Error(`No npm tarballs found in ${directory}`)

  const packages: PackageTarball[] = []
  let top: PackageTarball | undefined
  for (const file of files) {
    const item = readPackage(file, version)
    if (item.name === "pendix") {
      top = item
      continue
    }
    if (!item.name.startsWith("@pendix/")) throw new Error(`Unexpected package in release: ${item.name}`)
    packages.push(item)
  }
  if (!top) throw new Error("The top-level pendix package is missing")
  if (packages.length === 0) throw new Error("No platform packages were found")

  const result = await publishNpmPackages({
    version,
    distTag,
    packages,
    top,
    versionExists: async (name, requested) => {
      const check = Bun.spawnSync(viewArgs(name, requested, { registry }), {
        stdout: "ignore",
        stderr: "ignore",
      })
      return check.exitCode === 0
    },
    publish: async (item, tag) => {
      await runNpmPublish(publishArgs(item.file, tag, { provenance, registry }))
    },
  })
  console.log(`Published ${result.published.length}, skipped ${result.skipped.length}`)
}

if (import.meta.main) {
  await main()
}
