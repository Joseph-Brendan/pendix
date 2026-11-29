import { describe, expect, it } from "vitest"
import { DEFAULT_PENDIX_API_URL, resolvePendixApiUrl } from "../src/urls.js"

describe("AUDIT API URL safety", () => {
  it("AUDIT-25: a remote PENDIX_API_URL must use https", () => {
    expect(() => resolvePendixApiUrl({ PENDIX_API_URL: "http://api.example.com" })).toThrow()
    expect(() => resolvePendixApiUrl({ PENDIX_API_URL: "ftp://api.example.com" })).toThrow()
    expect(() => resolvePendixApiUrl({ PENDIX_API_URL: "not a url" })).toThrow()
  })

  it("allows https for remote hosts and http for loopback", () => {
    expect(resolvePendixApiUrl({ PENDIX_API_URL: "https://api.pendix.dev" })).toBe("https://api.pendix.dev")
    expect(resolvePendixApiUrl({ PENDIX_API_URL: "http://127.0.0.1:3001/" })).toBe("http://127.0.0.1:3001")
    expect(resolvePendixApiUrl({ PENDIX_API_URL: "http://localhost:3001" })).toBe("http://localhost:3001")
    expect(resolvePendixApiUrl({ PENDIX_API_URL: "http://[::1]:3001" })).toBe("http://[::1]:3001")
  })

  it("falls back to the production API when no override is set", () => {
    expect(resolvePendixApiUrl({})).toBe(DEFAULT_PENDIX_API_URL)
    expect(resolvePendixApiUrl({ PENDIX_API_URL: "   " })).toBe(DEFAULT_PENDIX_API_URL)
  })
})
