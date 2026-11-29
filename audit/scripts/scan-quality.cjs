const ts = require("/Users/josephbrendan/Projects/pendix/node_modules/typescript/lib/typescript.js")
const { readdirSync, readFileSync, statSync } = require("node:fs")
const path = require("node:path")

const base = "/Users/josephbrendan/Projects/pendix"
const roots = [
  "packages/shared/src",
  "packages/recorder/src",
  "packages/grader/src",
  "apps/cloud/src",
  "apps/web/src",
  "scripts",
]

const extraFiles = [
  "packages/cli/src/pendix-auth/client.ts",
  "packages/cli/src/pendix-auth/storage.ts",
  "packages/cli/src/pendix-auth/gate.ts",
  "packages/cli/src/pendix-auth/graded-notice.ts",
  "packages/cli/src/pendix-auth/session-end.ts",
  "packages/cli/src/commands/handlers/login.ts",
  "packages/cli/src/commands/handlers/logout.ts",
  "packages/cli/src/commands/handlers/whoami.ts",
  "packages/cli/src/commands/handlers/sessions.ts",
  "packages/cli/src/commands/handlers/debug/redact-session.ts",
  "packages/cli/src/commands/handlers/default.ts",
  "packages/cli/src/services/updater.ts",
  "packages/core/src/plugin/teach.ts",
  "packages/core/src/plugin/recorder.ts",
  "packages/tui/src/context/account.tsx",
  "packages/tui/src/context/teach.tsx",
  "packages/tui/src/feature-plugins/home/footer.tsx",
  "packages/tui/src/feature-plugins/prompt/footer.tsx",
  "packages/tui/src/theme/pendix.ts",
]

function walk(directory) {
  const files = []
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) files.push(...walk(full))
    else if (/\.(ts|tsx|md)$/.test(entry) && !entry.endsWith(".d.ts")) files.push(full)
  }
  return files
}

const result = {
  todos: [],
  consoleLog: [],
  any: [],
  nonNull: [],
  typeAssertions: [],
  orange: [],
  dashes: [],
}

const allFiles = roots.flatMap((root) => walk(path.join(base, root))).concat(extraFiles.map((file) => path.join(base, file)))
for (const file of allFiles) {
  {
    const relative = path.relative(base, file)
    const text = readFileSync(file, "utf8")
    for (const [index, line] of text.split("\n").entries()) {
      if (/\b(TODO|FIXME)\b/.test(line)) result.todos.push({ file: relative, line: index + 1, text: line.trim().slice(0, 160) })
      if (/console\.log\s*\(/.test(line)) result.consoleLog.push({ file: relative, line: index + 1, text: line.trim().slice(0, 160) })
      if (/[\u2014\u2013]/.test(line) && !relative.startsWith("ENGINE-NOTES")) {
        result.dashes.push({ file: relative, line: index + 1, text: line.trim().slice(0, 160) })
      }
      if (/(#FF5A1F|bg-hot-orange|text-hot-orange|outline-hot-orange|hotOrange)/i.test(line)) {
        result.orange.push({ file: relative, line: index + 1, text: line.trim().slice(0, 160) })
      }
    }
    if (!/\.(ts|tsx)$/.test(file)) continue
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    const visit = (node) => {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      if (node.kind === ts.SyntaxKind.AnyKeyword) result.any.push({ file: relative, line })
      if (ts.isNonNullExpression(node)) result.nonNull.push({ file: relative, line, text: node.getText(source).slice(0, 120) })
      if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
        result.typeAssertions.push({ file: relative, line, text: node.getText(source).slice(0, 120) })
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
}

process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
