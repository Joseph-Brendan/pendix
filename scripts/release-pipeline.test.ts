import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"

const root = path.resolve(import.meta.dir, "..")

function workflow(name: string): Record<string, any> {
  return Bun.YAML.parse(readFileSync(path.join(root, ".github", "workflows", name), "utf8")) as Record<string, any>
}

function jobText(job: Record<string, any>): string {
  return JSON.stringify(job)
}

describe("release workflows", () => {
  test("ci.yml runs on every push and pull request with all required checks", () => {
    const ci = workflow("ci.yml")
    expect(ci.on.push).toBeDefined()
    expect(ci.on.pull_request).toBeDefined()

    const jobs = ci.jobs as Record<string, any>
    for (const name of ["lint", "typecheck", "unit", "api", "playwright", "extension", "branding"]) {
      expect(jobs[name], `missing ci job ${name}`).toBeDefined()
    }

    expect(jobText(jobs.lint)).toContain("bun run lint")
    expect(jobText(jobs.typecheck)).toContain("bun run typecheck")
    expect(jobText(jobs.unit)).toContain("bun turbo test")
    expect(jobText(jobs.unit)).toContain("test:engine")
    expect(jobText(jobs.api)).toContain("--cwd apps/cloud test")
    expect(jobText(jobs.api)).toContain("TEST_DATABASE_URL")
    expect(jobText(jobs.playwright)).toContain("--cwd apps/web test:e2e")
    expect(jobText(jobs.extension)).toContain("--cwd apps/vscode test")
    expect(jobText(jobs.branding)).toContain("scripts/check-branding.ts")
  })

  test("release.yml builds the five binaries, npm packages, a GitHub Release and both marketplaces on v tags", () => {
    const release = workflow("release.yml")
    expect(release.on.push.tags).toEqual(["v*"])

    const jobs = release.jobs as Record<string, any>
    for (const name of ["build", "package", "github-release", "publish-npm", "publish-vscode", "publish-openvsx"]) {
      expect(jobs[name], `missing release job ${name}`).toBeDefined()
    }

    const targets = JSON.stringify(jobs.build.strategy.matrix.target)
    for (const target of ["darwin-arm64", "darwin-x64", "windows-x64", "linux-x64", "linux-arm64"]) {
      expect(targets).toContain(target)
    }
    expect(jobText(jobs.package)).toContain("sha256sum")
    expect(jobText(jobs["publish-npm"])).toContain("NPM_TOKEN")
    expect(jobs["publish-vscode"].permissions?.["id-token"]).toBe("write")
    expect(jobText(jobs["publish-vscode"])).toContain("--oidc")
    expect(jobText(jobs["publish-openvsx"])).toContain("OVSX_PAT")
    expect(jobText(jobs["publish-vscode"])).not.toContain("VSCE_PAT")
  })
})
