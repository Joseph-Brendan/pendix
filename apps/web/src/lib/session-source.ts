export function sessionSourceLabel(source: string | undefined): string | null {
  switch (source) {
    case "claude-code":
      return "Claude Code"
    case "codex":
      return "Codex"
    default:
      return null
  }
}
