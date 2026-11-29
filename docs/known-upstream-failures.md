# Known upstream test failures

These tests fail at the upstream commit Pendix is based on, so they are not caused by Pendix changes. They must not be edited in the upstream test files. CI skips them by name in `script/test-engine.ts`; that file and the skip step in `.github/workflows/check-test.yml` both point here.

Upstream commit: `72fbe177151a84190093f17104aa87fe7b379fed`

| Package | Test | Error |
| --- | --- | --- |
| `@pendix/core` | `ShellTool conditional process substitution > conditional substitutions respect once` | The real shell returns `/bin/bash: wait: pid ... is not a child of this shell` and a process-substitution result that does not match the expected success. |
| `@pendix/core` | `ShellTool conditional process substitution > conditional substitutions respect always` | The same real-shell process-substitution mismatch. |
| `@pendix/core` | `real-shell compound syntax > bash: printf '%s' "$(probe() case value in value) scan_probe;; *) scan_other;; esac; probe)"` | `/bin/bash: command substitution: line 0: syntax error near unexpected token 'newline'` on the host bash. |
| `@pendix/gui-plugins` | `a page whose process ends is logged once with Electron's reason and exit code and its origin only, and the agent hears the reason` | Expected `render-process-gone crashed 2`, got `render-process-gone killed 2` from the pinned Electron on this host. |
| `@pendix/tui` | `paints per-character generator colors over the parent background` | Expected the two-cell emoji `👍🏽b`, got `  b`; the host grapheme width for the emoji differs. |

The core ripgrep and search tests are not in this list. They need `rg` on `PATH`; when it is missing, install ripgrep rather than skipping them. The tree-sitter warnings printed by the TUI suite are informational and do not fail a test.
