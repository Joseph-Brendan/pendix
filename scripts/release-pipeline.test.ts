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
    for (const name of ["lint", "typecheck", "unit", "api", "playwright", "extension", "branding", "cli-size"]) {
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
    expect(jobText(jobs["cli-size"])).toContain("scripts/check-size-budget.ts")
    expect(jobText(jobs["cli-size"])).toContain("scripts/check-tarballs.ts")
  })

  test("release.yml builds the five binaries, checks size budgets, publishes with provenance, and verifies npm install on ubuntu and macos", () => {
    const release = workflow("release.yml")
    expect(release.on.push.tags).toEqual(["v*"])

    const jobs = release.jobs as Record<string, any>
    for (const name of [
      "build",
      "package",
      "github-release",
      "publish-npm",
      "verify-npm-install",
      "publish-vscode",
      "publish-openvsx",
    ]) {
      expect(jobs[name], `missing release job ${name}`).toBeDefined()
    }

    const targets = JSON.stringify(jobs.build.strategy.matrix.target)
    for (const target of ["darwin-arm64", "darwin-x64", "windows-x64", "linux-x64", "linux-arm64"]) {
      expect(targets).toContain(target)
    }
    expect(jobText(jobs.build)).toContain("scripts/check-size-budget.ts")
    expect(jobText(jobs.package)).toContain("scripts/check-size-budget.ts")
    expect(jobText(jobs.package)).toContain("scripts/check-tarballs.ts")
    expect(jobText(jobs.package)).toContain("sha256sum")
    expect(jobText(jobs.package)).toContain("cli-*")
    expect(jobText(jobs.package)).toContain("merge-multiple")

    expect(jobs["publish-npm"]["timeout-minutes"]).toBeGreaterThanOrEqual(20)
    expect(jobs["publish-npm"].permissions?.["id-token"]).toBe("write")
    expect(jobs["publish-npm"].permissions?.contents).toBe("read")
    expect(jobText(jobs["publish-npm"])).toContain("NODE_AUTH_TOKEN")
    expect(jobText(jobs["publish-npm"])).toContain("registry-url")
    expect(jobText(jobs["publish-npm"])).toContain("NPM_TOKEN")
    expect(jobText(jobs["publish-npm"])).toContain("--provenance")

    const verify = jobs["verify-npm-install"]
    expect(verify.name).toBe("verify npm install")
    expect(verify.needs).toContain("publish-npm")
    expect(verify.strategy.matrix.os).toEqual(["ubuntu-latest", "macos-latest"])
    expect(jobText(verify)).toContain("npm install -g")
    expect(jobText(verify)).toContain("pendix --version")
    expect(jobText(verify)).toContain("npx --yes")

    expect(jobs["publish-vscode"].permissions?.["id-token"]).toBe("write")
    expect(jobs["publish-vscode"].permissions?.contents).toBe("read")
    expect(jobs["publish-vscode"].environment).toBeUndefined()
    expect(jobText(jobs["publish-vscode"])).toContain("--oidc")
    expect(jobText(jobs["publish-openvsx"])).toContain("OVSX_PAT")
    expect(jobText(jobs["publish-vscode"])).not.toContain("VSCE_PAT")
  })

  test("release.yml separates test releases from real releases", () => {
    const release = workflow("release.yml")
    const jobs = release.jobs as Record<string, any>
    expect(jobText(jobs.version)).toContain("scripts/release-channel.ts")
    expect(jobs.version.outputs.dist_tag).toBeDefined()
    expect(jobs.version.outputs.prerelease).toBeDefined()
    expect(jobs.version.outputs.extensions).toBeDefined()

    expect(jobText(jobs["github-release"])).toContain("--prerelease")
    expect(jobText(jobs["github-release"])).toContain("--latest=false")
    expect(jobText(jobs["publish-npm"])).toContain("DIST_TAG")
    expect(jobText(jobs["publish-npm"])).toContain("scripts/publish-npm.ts")
    expect(jobText(jobs["publish-npm"])).not.toContain("npm publish")
    for (const name of ["extension", "publish-vscode", "publish-openvsx"]) {
      expect(jobText(jobs[name])).toContain("needs.version.outputs.extensions == 'true'")
    }
  })

  test("release.yml uses valid downloadable artifact action pins", () => {
    const release = workflow("release.yml")
    const jobs = release.jobs as Record<string, any>
    const pins = new Set<string>()
    for (const job of Object.values(jobs)) {
      for (const step of job.steps ?? []) {
        if (typeof step.uses === "string" && step.uses.startsWith("actions/download-artifact@")) {
          pins.add(step.uses)
        }
      }
    }
    expect([...pins]).toEqual(["actions/download-artifact@d3f86a106a0bac45b974a628896c90dbdf5c8093"])
  })

  test("Open VSX publishes the Pendix namespace", () => {
    const extension = JSON.parse(readFileSync(path.join(root, "apps/vscode/package.json"), "utf8")) as {
      publisher?: string
    }
    expect(extension.publisher).toBe("pendix")
  })
})
