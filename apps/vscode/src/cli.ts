import { execFile } from "node:child_process"
import type { SessionRow, WhoamiData } from "./types"

interface CliResult {
  readonly stdout: string
  readonly stderr: string
  readonly code: number | null
  readonly missing: boolean
}

export class PendixCli {
  constructor(private readonly executable: () => string) {}

  private run(args: readonly string[]): Promise<CliResult> {
    return new Promise((resolve) => {
      execFile(
        this.executable(),
        [...args],
        {
          timeout: 5_000,
          maxBuffer: 1024 * 1024,
          windowsHide: true,
          shell: process.platform === "win32",
        },
        (error, stdout, stderr) => {
          const missing = Boolean(
            error && (error as NodeJS.ErrnoException).code === "ENOENT",
          )
          const code = error
            ? typeof (error as NodeJS.ErrnoException).code === "number"
              ? Number((error as NodeJS.ErrnoException).code)
              : 1
            : 0
          resolve({
            stdout: String(stdout ?? ""),
            stderr: String(stderr ?? ""),
            code,
            missing,
          })
        },
      )
    })
  }

  async isAvailable(): Promise<boolean> {
    const result = await this.run(["--version"])
    return !result.missing && result.code === 0
  }

  async whoami(): Promise<WhoamiData | null> {
    const result = await this.run(["whoami", "--json"])
    if (result.missing) return null
    try {
      const parsed = JSON.parse(result.stdout) as WhoamiData
      return parsed && typeof parsed.signed_in === "boolean" ? parsed : null
    } catch {
      return null
    }
  }

  async sessions(): Promise<readonly SessionRow[]> {
    const result = await this.run(["sessions", "--json"])
    if (result.missing) return []
    try {
      const parsed = JSON.parse(result.stdout) as { sessions?: unknown }
      if (!Array.isArray(parsed.sessions)) return []
      return parsed.sessions.flatMap((item): SessionRow[] => {
        if (!item || typeof item !== "object") return []
        const row = item as Record<string, unknown>
        if (typeof row.id !== "string") return []
        return [
          {
            id: row.id,
            project: typeof row.project === "string" && row.project ? row.project : "-",
            status: typeof row.status === "string" ? row.status : "local",
            score: typeof row.score === "number" ? row.score : null,
            time: typeof row.time === "string" ? row.time : "",
          },
        ]
      })
    } catch {
      return []
    }
  }
}
