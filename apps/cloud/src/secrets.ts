/**
 * Secrets that a production deployment must provide. Values are never logged or
 * included in error messages; only the variable names and the reason are.
 */
export const REQUIRED_PRODUCTION_SECRETS = [
  "AUTH_SECRET",
  "RESEND_API_KEY",
  "FLW_SECRET_KEY",
  "FLW_WEBHOOK_HASH",
  "PAYOUT_ENCRYPTION_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "DEEPSEEK_API_KEY",
] as const

export type RequiredProductionSecret = (typeof REQUIRED_PRODUCTION_SECRETS)[number]

export const MIN_SECRET_LENGTH = 32

const KNOWN_EXAMPLE_SECRETS = new Set([
  "dev-only-insecure-fallback-secret-32",
  "replace-with-32-byte-random-hex",
  "test-auth-secret-32-bytes-long-0000",
  "audit-test-auth-secret-32-bytes-long",
  "change-me",
  "changeme",
  "change_me",
  "your-secret-here",
  "your_secret_here",
  "your-secret",
  "example",
  "example-secret",
  "placeholder",
  "password",
  "secret",
  "supersecret",
  "insecure",
  "development",
  "dev-secret",
  "prod-secret",
])

export interface SecretProblem {
  readonly name: string
  readonly reason: "missing" | "empty" | "too_short" | "known_example"
}

export function checkProductionSecret(name: string, value: string | undefined): SecretProblem | undefined {
  if (value === undefined) return { name, reason: "missing" }
  if (value.trim() === "") return { name, reason: "empty" }
  if (value.length < MIN_SECRET_LENGTH) return { name, reason: "too_short" }
  if (KNOWN_EXAMPLE_SECRETS.has(value.toLowerCase()) || value.toLowerCase().startsWith("replace-with-")) {
    return { name, reason: "known_example" }
  }
  return undefined
}

export function checkProductionSecrets(
  env: Readonly<Record<string, string | undefined>>,
  names: readonly string[] = REQUIRED_PRODUCTION_SECRETS,
): SecretProblem[] {
  const problems: SecretProblem[] = []
  for (const name of names) {
    const problem = checkProductionSecret(name, env[name])
    if (problem) problems.push(problem)
  }
  return problems
}

export function formatSecretProblems(problems: readonly SecretProblem[]): string {
  return problems.map((problem) => `${problem.name} (${problem.reason})`).join(", ")
}

/**
 * Called by loadEnv for production API and worker startup. The message names
 * the variables only; no value from the environment is ever echoed.
 */
export function assertProductionSecrets(env: Readonly<Record<string, string | undefined>>): void {
  const problems = checkProductionSecrets(env)
  if (problems.length > 0) {
    throw new Error(`Refusing to start: missing or invalid required secrets: ${formatSecretProblems(problems)}`)
  }
}

/**
 * createApp is also constructed directly in tests and scripts, so it checks the
 * auth secret itself. There is no fallback secret outside the test environment.
 */
export const TEST_AUTH_SECRET_FALLBACK = "test-only-auth-secret-32-bytes-long-000"

export function resolveAuthSecret(input: {
  readonly provided: string | undefined
  readonly nodeEnv: string
}): string {
  const value = input.provided ?? ""
  if (input.nodeEnv === "test") {
    if (value === "") return TEST_AUTH_SECRET_FALLBACK
    return value
  }
  const problem = checkProductionSecret("AUTH_SECRET", value)
  if (problem) {
    throw new Error(`Refusing to start: AUTH_SECRET is ${problem.reason.replace("_", " ")}`)
  }
  return value
}
