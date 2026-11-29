import { describe, expect, it } from "vitest"
import { parseEnvValues, redactText } from "../../packages/recorder/src/redact.js"

describe("C6: redaction edge cases", () => {
  it("redacts secrets inside JSON strings, escapes and URLs", () => {
    const json = JSON.stringify({
      key: "sk-ant-api03-9xYzAbCdEfGhIjKlMnOpQrStUvWxYz0123456789_AA",
      email: "ada@example.com",
    })
    const cleaned = redactText(json, { includePii: true })
    expect(cleaned.text).toContain("[REDACTED:anthropic_key]")
    expect(cleaned.text).toContain("[REDACTED:email]")

    const url = redactText("https://example.com/callback?email=ada@example.com", { includePii: true })
    expect(url.text).toContain("[REDACTED:email]")
  })

  it("only redacts project env values longer than six characters", () => {
    const values = parseEnvValues("SIX=abcdef\nSEVEN=abcdefg\n")
    expect(values).toContain("abcdefg")
    expect(values).not.toContain("abcdef")
  })

  it("understands comments, quotes, export prefixes and blank lines", () => {
    const values = parseEnvValues(
      ["# comment", "", 'QUOTED="quoted-secret-value"', "export EXPORTED=exported-secret-value", "PLAIN=plain-secret-value"].join(
        "\n",
      ),
    )
    expect(values).toContain("quoted-secret-value")
    expect(values).toContain("exported-secret-value")
    expect(values).toContain("plain-secret-value")
  })

  it("AUDIT-38: a quoted .env value with a trailing comment is still redacted", () => {
    const values = parseEnvValues('TOKEN="abcdefg" # local only')
    expect(values).toContain("abcdefg")
    const cleaned = redactText("the value is abcdefg", { envValues: values })
    expect(cleaned.text).not.toContain("abcdefg")
  })
})
