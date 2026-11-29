import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { BRAND_COLOURS } from "@pendix/shared/brand"

const ROOT = path.resolve(import.meta.dirname, "../../..")

function read(relativePath: string): string {
  return readFileSync(path.join(ROOT, relativePath), "utf8")
}

function luminance(hex: string): number {
  const value = hex.replace("#", "")
  const channels = [0, 2, 4].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16) / 255)
  const linear = channels.map((channel) => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!
}

function contrast(a: string, b: string): number {
  const first = luminance(a)
  const second = luminance(b)
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05)
}

describe("AUDIT brand colour rules", () => {
  it("AUDIT-28: the hot orange email button uses ink text that meets WCAG AA", () => {
    expect(contrast(BRAND_COLOURS.ink, BRAND_COLOURS.hotOrange)).toBeGreaterThanOrEqual(4.5)
    for (const file of ["apps/cloud/src/emails/session-report.tsx", "apps/cloud/src/emails/weekly-assessment.tsx"]) {
      const source = read(file)
      expect(source, file).toContain("backgroundColor: BRAND_COLOURS.hotOrange")
      expect(source, file).toContain("color: BRAND_COLOURS.ink")
      expect(source, file).not.toMatch(/backgroundColor:\s*BRAND_COLOURS\.hotOrange,\s*[^}]*color:\s*BRAND_COLOURS\.white/s)
    }
  })

  it("AUDIT-39: a learner screen uses at most one hot orange main action", () => {
    const home = read("apps/web/src/pages/HomePage.tsx")
    const orangeActions = home.match(/bg-hot-orange/g) ?? []
    expect(orangeActions.length).toBeLessThanOrEqual(1)
  })

  it("the terminal theme only uses hot orange on the approved tokens", () => {
    const theme = read("packages/tui/src/theme/pendix.ts")
    const allowed = [
      "logoDot",
      "scoreBadge",
      "teachModeTag",
      "mainActionHint",
      "border",
      "focused",
      "selected",
      "accent",
      "400:",
    ]
    for (const line of theme.split("\n")) {
      if (!line.includes("hotOrange")) continue
      expect(allowed.some((token) => line.includes(token)), line).toBe(true)
    }
  })
})
