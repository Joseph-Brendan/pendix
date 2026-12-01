import type { MentorStatus } from "./types.js"

export interface MentorCountry {
  readonly code: string
  readonly name: string
  readonly currency: string
}

export interface MentorOption {
  readonly id: string
  readonly label: string
}

// Flutterwave bank payout currencies and countries, checked 2026-12-01.
export const MENTOR_COUNTRIES: readonly MentorCountry[] = [
  { code: "NG", name: "Nigeria", currency: "NGN" },
  { code: "GH", name: "Ghana", currency: "GHS" },
  { code: "KE", name: "Kenya", currency: "KES" },
  { code: "ZA", name: "South Africa", currency: "ZAR" },
  { code: "UG", name: "Uganda", currency: "UGX" },
  { code: "TZ", name: "Tanzania", currency: "TZS" },
  { code: "ZM", name: "Zambia", currency: "ZMW" },
  { code: "CM", name: "Cameroon", currency: "XAF" },
  { code: "CI", name: "Cote d'Ivoire", currency: "XOF" },
  { code: "SN", name: "Senegal", currency: "XOF" },
  { code: "SL", name: "Sierra Leone", currency: "SLL" },
  { code: "MW", name: "Malawi", currency: "MWK" },
] as const

export const MENTOR_LANGUAGES: readonly MentorOption[] = [
  { id: "english", label: "English" },
  { id: "french", label: "French" },
  { id: "portuguese", label: "Portuguese" },
  { id: "arabic", label: "Arabic" },
  { id: "swahili", label: "Swahili" },
  { id: "yoruba", label: "Yoruba" },
  { id: "igbo", label: "Igbo" },
  { id: "hausa", label: "Hausa" },
  { id: "amharic", label: "Amharic" },
  { id: "zulu", label: "Zulu" },
  { id: "afrikaans", label: "Afrikaans" },
  { id: "spanish", label: "Spanish" },
  { id: "hindi", label: "Hindi" },
] as const

export const MENTOR_STACKS: readonly MentorOption[] = [
  { id: "typescript", label: "TypeScript" },
  { id: "javascript", label: "JavaScript" },
  { id: "react", label: "React" },
  { id: "nextjs", label: "Next.js" },
  { id: "nodejs", label: "Node.js" },
  { id: "python", label: "Python" },
  { id: "django", label: "Django" },
  { id: "flask", label: "Flask" },
  { id: "go", label: "Go" },
  { id: "rust", label: "Rust" },
  { id: "java", label: "Java" },
  { id: "spring", label: "Spring" },
  { id: "kotlin", label: "Kotlin" },
  { id: "swift", label: "Swift" },
  { id: "flutter", label: "Flutter" },
  { id: "php", label: "PHP" },
  { id: "laravel", label: "Laravel" },
  { id: "ruby", label: "Ruby" },
  { id: "rails", label: "Rails" },
  { id: "csharp", label: "C#" },
  { id: "dotnet", label: ".NET" },
  { id: "sql", label: "SQL" },
  { id: "postgresql", label: "PostgreSQL" },
  { id: "mongodb", label: "MongoDB" },
  { id: "devops", label: "DevOps" },
  { id: "aws", label: "AWS" },
  { id: "docker", label: "Docker" },
  { id: "kubernetes", label: "Kubernetes" },
  { id: "ai-ml", label: "AI and ML" },
  { id: "data-science", label: "Data science" },
] as const

export const MENTOR_STATUSES = [
  "applied",
  "test_passed",
  "test_failed",
  "interview_scheduled",
  "interview_passed",
  "rejected",
  "probation",
  "active",
  "suspended",
  "removed",
] as const satisfies readonly MentorStatus[]

export const MENTOR_PASS_RATE = 0.8
export const MENTOR_RETAKE_DAYS = 14
export const MENTOR_TEST_PROMPT_COUNT = 20
export const MENTOR_TERMS_VERSION = "2026-01"
export const MENTOR_MAX_ID_BYTES = 5 * 1024 * 1024
export const MENTOR_MONTHLY_EARNING_CENTS = 1000
export const MENTOR_MISSED_REVIEW_DEDUCTION_CENTS = 250
export const MENTOR_ID_CONTENT_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
] as const

export function mentorCountryByCode(code: string): MentorCountry | undefined {
  return MENTOR_COUNTRIES.find((country) => country.code === code.trim().toUpperCase())
}

export function mentorLanguageLabel(id: string): string {
  return MENTOR_LANGUAGES.find((language) => language.id === id)?.label ?? id
}

export function mentorStackLabel(id: string): string {
  return MENTOR_STACKS.find((stack) => stack.id === id)?.label ?? id
}
