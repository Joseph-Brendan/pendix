# Pendix CLI Binary Size Analysis

This document records the measured binary sizes of Pendix (`packages/cli`), compares them against upstream OpenCode (`anomalyco/opencode`), breaks down what is inside the binary, and tracks every size reduction step.

## 1. Baseline Measurements (Before Shrinking)

Measured on macOS arm64 (`darwin-arm64`) with Bun `1.4.4`, and from GitHub Releases for all five platforms.

### Upstream OpenCode Reference Releases

Note that `anomalyco/opencode` has two active release lines on GitHub:
- **`v1.19.6`**: marked as GitHub's `Latest` release (returned by `gh release download -R anomalyco/opencode` without a tag). Built without JSC bytecode (`bytecode: false`).
- **`v2.4.4`**: newest V2 release (same V2 Effect architecture as Pendix's merge base `v2.4.0` at `72fbe17715`). Built with JSC bytecode (`bytecode: true`) and an embedded brotli-compressed SolidJS web UI archive (`bun-app-archive.bin`).
- **Merge base `v2.4.0` (`72fbe17715`)**: built locally from a clean temporary git worktree with its own `packages/cli/script/build.ts` for `darwin-arm64`.

| Platform | Upstream `v1.19.6` (`Latest`) binary | Upstream `v1.19.6` archive | Upstream `v2.4.4` (V2) binary | Upstream `v2.4.4` archive | Pendix `v0.9.0-rc.3` binary | Pendix `v0.9.0-rc.3` `.tgz` |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `darwin-arm64` | 182,133,568 B (173.70 MiB) | 64,493,115 B | 231,611,392 B (220.88 MiB) | 115,557,588 B | 240,773,090 B (229.62 MiB) | 115,826,476 B |
| `darwin-x64` | 195,440,480 B (186.39 MiB) | 69,315,249 B | 234,326,240 B (223.47 MiB) | 115,685,816 B | 241,020,382 B (229.86 MiB) | 113,509,677 B |
| `linux-arm64` | 212,651,000 B (202.80 MiB) | 78,729,407 B | 261,082,104 B (248.99 MiB) | 129,267,632 B | 268,880,888 B (256.42 MiB) | 127,977,390 B |
| `linux-x64` | 215,845,040 B (205.85 MiB) | 79,862,500 B | 266,795,184 B (254.44 MiB) | 131,047,963 B | 274,520,240 B (261.80 MiB) | 129,814,577 B |
| `windows-x64` | 213,026,184 B (203.16 MiB) | 81,943,749 B | 270,011,272 B (257.50 MiB) | 132,938,540 B | 277,715,968 B (264.85 MiB) | 131,749,599 B |

Local merge-base build (`72fbe17715`, `v2.4.0`, `darwin-arm64`): **241,251,938 B (230.08 MiB)** (`478,848 B` larger than Pendix `v0.9.0-rc.3` because Pendix removed OpenCode's telemetry and OpenCode-hosted provider plugins while adding ~70 KB of Pendix code).

## 2. Inside the Baseline `darwin-arm64` Binary (`240,773,090 B`)

Inspected directly from the Mach-O `__BUN/__bun` standalone module graph and Bun's `metafile: true` output.

### Top-Level Binary Breakdown

| Segment / Category | Pendix `rc.3` | Upstream `v2.4.0` (merge base) | Upstream `v2.4.4` | Upstream `v1.19.6` (`Latest`) |
| --- | ---: | ---: | ---: | ---: |
| Base Bun runtime (Mach-O executable) | 90,326,521 B (86.14 MiB) | 90,337,802 B (86.15 MiB) | 88,933,279 B (84.81 MiB) | 88,839,500 B (84.72 MiB) |
| JS precompiled bytecode (`bytecode: true`) | 49,850,040 B (47.54 MiB) | 50,140,816 B (47.82 MiB) | 50,758,128 B (48.41 MiB) | 0 B (0.00 MiB) |
| Embedded OpenCode Web UI (`bun-app-archive.bin`) | 26,869,143 B (25.62 MiB) | 26,868,642 B (25.62 MiB) | 26,305,092 B (25.09 MiB) | Unpacked into JS/fonts/media |
| Native `.dylib` (`libfff_c`, `libopentui`, `librust_pty`) | 17,044,096 B (16.25 MiB) | 17,044,096 B (16.25 MiB) | 17,044,128 B (16.25 MiB) | 13,942,496 B (13.30 MiB) |
| Minified JS bundle (`contents`, 686 chunks) | 16,529,385 B (15.76 MiB) | 16,650,091 B (15.88 MiB) | 17,399,671 B (16.59 MiB) | 63,787,077 B (60.83 MiB) |
| Native `.node` (`@number0/iroh`, `@parcel/watcher`) | 12,385,712 B (11.81 MiB) | 12,385,712 B (11.81 MiB) | 12,385,712 B (11.81 MiB) | 342,608 B (0.33 MiB) |
| Embedded text (`models-dev/snapshot.txt` + prompts) | 9,932,551 B (9.47 MiB) | 9,932,561 B (9.47 MiB) | 59,971 B (0.06 MiB) | 198,878 B (0.19 MiB) |
| WASM (`photon_rs_bg` + 6 `tree-sitter` grammars) | 6,897,659 B (6.58 MiB) | 6,897,659 B (6.58 MiB) | 6,897,659 B (6.58 MiB) | 7,816,026 B (7.45 MiB) |
| Embedded `opencode-pty` persistent daemon binary | 2,714,352 B (2.59 MiB) | 2,714,352 B (2.59 MiB) | 2,714,352 B (2.59 MiB) | 0 B (0.00 MiB) |
| Source maps (`sourcemap: "none"`) | 0 B | 0 B | 0 B | 0 B |
| Small assets (`.scm`, `.mp3`, `.md`, metadata, alignment) | ~8.22 MB | ~8.28 MB | ~9.12 MB | ~7.21 MB |
| **Total** | **240,773,090 B** | **241,251,938 B** | **231,611,392 B** | **182,133,568 B** |

### Every Embedded Non-JS Asset in Pendix Baseline (`darwin-arm64`)

| Embedded Asset | Size (bytes) | Size (MiB) | Source / Purpose |
| --- | ---: | ---: | --- |
| `bun-app-archive-*.bin` | 26,869,143 | 25.62 | OpenCode SolidJS web UI (`packages/app/dist`, 2,810 files brotli-compressed). **Unshipped in Pendix (ENGINE-NOTES item 13).** |
| `iroh.darwin-arm64-*.node` | 12,043,104 | 11.49 | `@number0/iroh` P2P transport for `machine` / `pair` commands. |
| `snapshot-*.txt` | 9,866,946 | 9.41 | Raw uncompressed JSON `packages/core/src/models-dev/snapshot.txt`. Compresses to 257 KB with brotli. |
| `libfff_c-*.dylib` | 9,660,064 | 9.21 | `@ff-labs/fff-bin` fast fuzzy file finder native library. |
| `libopentui-*.dylib` | 6,896,096 | 6.58 | `@opentui/core` native terminal UI renderer. |
| `opencode-pty-*` | 2,714,352 | 2.59 | `@opencode/pty` persistent PTY daemon binary. |
| `photon_rs_bg-*.wasm` | 1,881,634 | 1.79 | `@silvia-odwyer/photon-node` WASM image resizer worker. |
| `tree-sitter-tsx-*.wasm` | 1,445,638 | 1.38 | Embedded TSX tree-sitter grammar for TUI syntax highlighting. |
| `tree-sitter-typescript-*.wasm` | 1,413,849 | 1.35 | Embedded TypeScript tree-sitter grammar. |
| `tree-sitter-zig-*.wasm` | 691,726 | 0.66 | Embedded Zig tree-sitter grammar. |
| `librust_pty_arm64-*.dylib` | 487,936 | 0.47 | `@lydell/node-pty` native PTY library. |
| `tree-sitter-markdown_inline-*.wasm` | 426,020 | 0.41 | Embedded Markdown inline tree-sitter grammar. |
| `tree-sitter-markdown-*.wasm` | 421,534 | 0.40 | Embedded Markdown tree-sitter grammar. |
| `tree-sitter-javascript-*.wasm` | 411,770 | 0.39 | Embedded JavaScript tree-sitter grammar. |
| `watcher-*.node` | 342,608 | 0.33 | `@parcel/watcher` native file watcher. |
| `tree-sitter-*.wasm` | 205,488 | 0.20 | `web-tree-sitter` runtime WASM. |
| Prompt `.txt` / `.md` files (14 files) | 74,244 | 0.07 | System prompts and built-in agent instructions (including `teach.md`). |
| Tree-sitter `.scm` query files (7 files) | 35,631 | 0.03 | Highlight and injection queries. |
| Notification `.mp3` files (5 files) | 21,969 | 0.02 | TUI alert sounds. |

### Top 30 Largest JS/JSON Modules in Pendix Baseline (`metafile` `bytesInOutput`)

| # | Output Bytes | Module |
| ---: | ---: | --- |
| 1 | 1,269,932 B | `@anthropic-ai/claude-agent-sdk/sdk.mjs` |
| 2 | 571,426 B | `@opentui/core/chunk-bun-xartp4ps.js` |
| 3 | 386,118 B | `@opentui/core/chunk-bun-v1wzs0bj.js` |
| 4 | 313,177 B | `@babel/parser/lib/index.js` |
| 5 | 245,928 B | `@opentui/core/index.bun.js` |
| 6 | 153,702 B | `@modelcontextprotocol/server/dist/ajvProvider-DyjnscPj.mjs` |
| 7 | 153,664 B | `@modelcontextprotocol/client/dist/ajvProvider-BIwGVY6G.mjs` |
| 8 | 150,040 B | `mime-db/db.json` |
| 9 | 121,811 B | `acorn/dist/acorn.mjs` |
| 10 | 103,788 B | `@babel/helpers/lib/helpers-generated.js` |
| 11 | 102,518 B | `gitlab-ai-provider/dist/index.mjs` |
| 12 | 101,680 B | `@modelcontextprotocol/client/dist/src-CeKsbNLO.mjs` |
| 13 | 100,434 B | `tar/dist/commonjs/index.min.js` |
| 14 | 99,898 B | `@modelcontextprotocol/server/dist/src-DdvbAHrR.mjs` |
| 15 | 91,508 B | `psychoscript/dist/prelude/bytecode.json` |
| 16 | 89,126 B | `html-entities/lib/named-references.js` |
| 17 | 87,406 B | `glob/dist/commonjs/index.min.js` |
| 18 | 86,967 B | `iconv-lite/encodings/tables/cp936.json` |
| 19 | 82,624 B | `packages/tui/src/routes/session/index.tsx` |
| 20 | 82,346 B | `glob/dist/esm/index.min.js` |
| 21 | 82,242 B | `iconv-lite/encodings/tables/cp950.json` |
| 22 | 79,581 B | `iconv-lite/encodings/tables/eucjp.json` |
| 23 | 75,389 B | `effect/dist/Schema.js` |
| 24 | 71,792 B | `@opentui/keymap/src/index.js` |
| 25 | 69,185 B | `iconv-lite/encodings/tables/cp949.json` |
| 26 | 68,141 B | `babel-plugin-jsx-dom-expressions/index.js` |
| 27 | 62,618 B | `@npmcli/config/lib/definitions/definitions.js` |
| 28 | 61,612 B | `effect/dist/encoding/SchemaBinary.js` |
| 29 | 59,373 B | `@modelcontextprotocol/client/dist/public-CvV4ZHkX.mjs` |
| 30 | 57,923 B | `@babel/types/lib/validators/generated/index.js` |

### Differences Larger Than 1 MB vs Upstream

1. **Pendix `rc.3` vs Upstream `v2.4.0` merge base (`-0.48 MB`)**:
   - **Zero** differences > 1 MB. Pendix's own packages (`@pendix/shared` 4.9 KB, `@pendix/recorder` 28.3 KB, `@pendix/mcp` 17.2 KB, CLI auth/hook commands ~20 KB) add only ~70 KB total, offset by removing OpenCode's telemetry and OpenCode-hosted provider code (~130 KB).
   - Verified zero modules from `apps/cloud`, `apps/web`, `apps/vscode`, `packages/grader`, `playwright`, `vitest`, `postgres`, or `resend`.
2. **Pendix `rc.3` vs Upstream `v2.4.4` (`+9.16 MB`)**:
   - **`models-dev/snapshot.txt` (`+9.87 MB`)**: Upstream `v2.4.4` stopped embedding the raw 9.87 MB `snapshot.txt` asset; Pendix `rc.3` inherited `v2.4.0`'s raw text embed.
3. **Pendix `rc.3` vs Upstream `v1.19.6` (`Latest`, `+58.64 MB`)**:
   - **Precompiled JSC bytecode (`+49.85 MB`)**: V2 enabled `bytecode: true` in `packages/cli/script/build.ts`, storing both minified JS and ~3x larger JSC bytecode; `v1.19.6` shipped with `bytecode: false` (0 B bytecode).
   - **Embedded OpenCode SolidJS web UI (`bun-app-archive.bin`, `+26.87 MB` of uncompressible brotli data)**: Built from `packages/app` even though Pendix does not ship OpenCode's web UI (ENGINE-NOTES item 13; Pendix ships `apps/web` at `app.pendix.dev`).
   - **`@number0/iroh` native module (`+12.04 MB`)**: New in V2 for `machine` / `pair`.
   - **Raw `models-dev/snapshot.txt` (`+9.87 MB`)**: New in V2.
   - **`opencode-pty` persistent daemon (`+2.71 MB`)**: New in V2.
   - Offset by V2 having smaller JS bundles (`-47.26 MB` JS contents because `v1.19.6` embedded unpacked web assets and fonts directly in `/$bunfs/root`).

## 3. Step-by-Step Shrink Measurements (`darwin-arm64`)

Measured sequentially on `darwin-arm64` before writing final 5-platform numbers:

| Step | Change | Binary size | Delta | Gzipped size | `pendix --version` median |
| --- | --- | ---: | ---: | ---: | ---: |
| 0 | Baseline (`v0.9.0-rc.3`) | 240,773,090 B (229.62 MiB) | 0 B | 116,313,397 B | 42.8 ms |
| 1 | Skip unshipped OpenCode `packages/app` web UI (`skipWebUi = true` by default) | 213,693,410 B (203.79 MiB) | -27,079,680 B (-25.83 MiB) | 89,347,494 B | 37.8 ms |
| 2 | Brotli-compress `models-dev/snapshot.txt` at build time (9.87 MB -> 257 KB, 4.1 ms decode) | 204,017,378 B (194.57 MiB) | -9,676,032 B (-9.23 MiB) | 88,987,313 B | 37.4 ms |
| 3 | Disable JSC `bytecode: true` (`bytecode: false`, matching upstream `v1.19.6`) | 145,614,434 B (138.87 MiB) | -58,402,944 B (-55.70 MiB) | 60,792,268 B | 100.2 ms |

Runtime verification of the final `darwin-arm64` binary:
- `pendix --version`: median `100.2 ms`, outputs `pendix v0.9.0-rc.4`
- `pendix hook claude-code`: warm runs `119.6 ms` and `122.4 ms` (well under the 300 ms limit in SPEC S23)
- `pendix serve --stdio`: boots cleanly, decodes the brotli models.dev catalog offline (`OPENCODE_DISABLE_MODELS_FETCH=true`), serves `/api/provider` with HTTP 200, and returns HTTP 404 on `/` without embedding OpenCode's web UI.

## 4. Final Before-and-After Comparison (All Five Platforms)

Every platform binary is now smaller than both upstream OpenCode `v2.4.4` (V2) and upstream OpenCode `v1.19.6` (`Latest`), and passes the strict `scripts/size-budget.json` budget (`v1.19.6` binary size + 10%) with 22% to 32% headroom to spare.

| Platform | Upstream `v1.19.6` (`Latest`) | Upstream `v2.4.4` (V2) | Budget (`v1.19.6` + 10%) | Pendix Before (`rc.3`) | Pendix After | Savings | % of Budget |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `darwin-arm64` | 182,133,568 B (173.70 MiB) | 231,611,392 B (220.88 MiB) | 200,346,924 B (191.07 MiB) | 240,773,090 B (229.62 MiB) | 145,614,434 B (138.87 MiB) | -95,158,656 B (-39.5%) | 72.7% |
| `darwin-x64` | 195,440,480 B (186.39 MiB) | 234,326,240 B (223.47 MiB) | 214,984,528 B (205.03 MiB) | 241,020,382 B (229.86 MiB) | 146,615,776 B (139.82 MiB) | -94,404,606 B (-39.2%) | 68.2% |
| `linux-arm64` | 212,651,000 B (202.80 MiB) | 261,082,104 B (248.99 MiB) | 233,916,100 B (223.08 MiB) | 268,880,888 B (256.42 MiB) | 174,443,512 B (166.36 MiB) | -94,437,376 B (-35.1%) | 74.6% |
| `linux-x64` | 215,845,040 B (205.85 MiB) | 266,795,184 B (254.44 MiB) | 237,429,544 B (226.43 MiB) | 274,520,240 B (261.80 MiB) | 180,115,632 B (171.77 MiB) | -94,404,608 B (-34.4%) | 75.9% |
| `windows-x64` | 213,026,184 B (203.16 MiB) | 270,011,272 B (257.50 MiB) | 234,328,802 B (223.47 MiB) | 277,715,968 B (264.85 MiB) | 183,311,872 B (174.82 MiB) | -94,404,096 B (-34.0%) | 78.2% |

### Packed npm Tarballs and GitHub Release Archives

| Package / Asset | Before (`rc.3`) `.tgz` | After `.tgz` | `.tgz` Savings | After GitHub Archive | Upstream `v1.19.6` Archive |
| --- | ---: | ---: | ---: | ---: | ---: |
| `@pendix/cli-darwin-arm64` | 115,826,476 B (110.46 MiB) | 60,371,004 B (57.57 MiB) | -47.9% | 60,807,813 B (`.zip`) | 64,493,115 B |
| `@pendix/cli-darwin-x64` | 113,509,677 B (108.25 MiB) | 58,787,319 B (56.06 MiB) | -48.2% | 59,216,583 B (`.zip`) | 69,315,249 B |
| `@pendix/cli-linux-arm64` | 127,977,390 B (122.05 MiB) | 73,260,327 B (69.87 MiB) | -42.8% | 73,830,582 B (`.tar.gz`) | 78,729,407 B |
| `@pendix/cli-linux-x64` | 129,814,577 B (123.80 MiB) | 75,108,373 B (71.63 MiB) | -42.1% | 75,616,977 B (`.tar.gz`) | 79,862,500 B |
| `@pendix/cli-windows-x64` | 131,749,599 B (125.65 MiB) | 77,038,012 B (73.47 MiB) | -41.5% | 77,545,076 B (`.zip`) | 81,943,749 B |
| `pendix` (main package) | 2,910 B (3 files) | 4,265 B (5 files: `package.json`, `README.md`, `LICENSE`, `postinstall.mjs`, `bin/pendix.exe`) | Under 50 KB limit (8.3%) | n/a | n/a |

## 5. Ongoing Enforcement

- `scripts/size-budget.json` and `scripts/check-size-budget.ts` enforce per-platform binary budgets in both `.github/workflows/ci.yml` (`cli-size` job on `linux-x64`) and `.github/workflows/release.yml` (each `build` matrix job and the `package` job across all five targets).
- `scripts/check-tarballs.ts` verifies that every `@pendix/cli-*` tarball contains only `package/package.json` and `package/bin/pendix[.exe]`, that every package declares an explicit `"files"` field, and that `pendix` contains only the launcher, `package.json`, `README.md`, and `LICENSE` under 50 KB packed.
- `packages/cli/script/verify-artifact.ts` rejects any binary containing forbidden payloads from `apps/cloud`, `apps/web`, `apps/vscode`, `packages/grader`, `playwright`, `vitest`, or OpenCode's unshipped web UI (`ghostty-web`, `KaTeX_Main-Regular`).
