import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { BRAND_COLOURS } from "../../packages/shared/src/brand.js"

const ROOT = path.resolve(import.meta.dirname, "../..")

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

describe("G4: brand colour rules", () => {
  it("AUDIT-28: white text on the hot orange email button meets WCAG AA", () => {
    expect(contrast(BRAND_COLOURS.white, BRAND_COLOURS.hotOrange)).toBeGreaterThanOrEqual(4.5)
  })

  it("AUDIT-39: a learner screen uses at most one hot orange main action", () => {
    const home = readFileSync(path.join(ROOT, "apps/web/src/pages/HomePage.tsx"), "utf8")
    const orangeActions = home.match(/bg-hot-orange/g) ?? []
    expect(orangeActions.length).toBeLessThanOrEqual(1)
  })

  it("C5/G4: the terminal theme only uses hot orange on the approved tokens", () => {
    const theme = readFileSync(path.join(ROOT, "packages/tui/src/theme/pendix.ts"), "utf8")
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
