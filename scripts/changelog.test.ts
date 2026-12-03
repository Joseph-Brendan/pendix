import { describe, expect, test } from "bun:test"
import { formatChangelogSection, insertChangelogSection } from "./changelog"

describe("changelog generation", () => {
  test("turns commit subjects into a release section", () => {
    const section = formatChangelogSection("1.2.3", "2026-12-03", [
      "feat: add installers",
      "fix: check checksums",
      "docs: changelog for v1.2.2",
    ])
    expect(section).toContain("## v1.2.3 - 2026-12-03")
    expect(section).toContain("- feat: add installers")
    expect(section).toContain("- fix: check checksums")
    expect(section).not.toContain("docs: changelog for v1.2.2")
  })

  test("inserts the new section before older releases", () => {
    const existing = "# Changelog\n\nRelease notes.\n\n## v1.2.2 - 2026-11-01\n\n### Changes\n\n- old\n"
    const updated = insertChangelogSection(existing, "## v1.2.3 - 2026-12-03\n\n### Changes\n\n- new\n")
    expect(updated.indexOf("## v1.2.3")).toBeLessThan(updated.indexOf("## v1.2.2"))
    expect(updated).toContain("- new")
    expect(updated).toContain("- old")
  })
})
