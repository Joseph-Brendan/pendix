import type { PromptResponse } from "@agentclientprotocol/sdk"
import { describe, expect, test } from "bun:test"
import { createServer } from "node:http"
import { createAcpFixture, expectOk, initialize, newSession } from "./subprocess"

describe("D3 network capture during a prompt session", () => {
  test("a full prompt reaches only the configured model server, never an OpenCode host", async () => {
    const hosts: string[] = []
    const proxy = createServer((request, response) => {
      hosts.push(request.url ?? "")
      response.writeHead(502).end()
    })
    proxy.on("connect", (request, socket) => {
      hosts.push(request.url ?? "")
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n")
    })
    await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve))
    const address = proxy.address()
    const port = typeof address === "object" && address ? address.port : 0
    const proxyUrl = `http://127.0.0.1:${port}`

    try {
      await using fixture = await createAcpFixture({
        env: {
          HTTP_PROXY: proxyUrl,
          HTTPS_PROXY: proxyUrl,
          ALL_PROXY: proxyUrl,
          NO_PROXY: "127.0.0.1,localhost",
          http_proxy: proxyUrl,
          https_proxy: proxyUrl,
          all_proxy: proxyUrl,
          no_proxy: "127.0.0.1,localhost",
        },
      })
      const acp = fixture.spawn()
      await initialize(acp)
      const session = await newSession(acp, fixture.home)

      const response = expectOk(
        await acp.request<PromptResponse>("session/prompt", {
          sessionId: session.sessionId,
          prompt: [{ type: "text", text: "Say accepted." }],
        }),
      )

      expect(response.stopReason).toBe("end_turn")
      expect(fixture.llm.requests.length).toBeGreaterThan(0)
      expect(
        hosts.filter((host) => /opencode\.ai|opncd\.ai/i.test(host)),
        "no OpenCode-owned host may be contacted during a prompt",
      ).toEqual([])
    } finally {
      await new Promise<void>((resolve) => proxy.close(() => resolve()))
    }
  }, 90_000)
})
