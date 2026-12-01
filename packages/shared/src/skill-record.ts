export const SKILL_RECORD_SECTIONS = [
  "prompt_trend",
  "understanding_trend",
  "assessments",
  "projects",
  "endorsements",
  "graded_sessions",
] as const

export type SkillRecordSection = (typeof SKILL_RECORD_SECTIONS)[number]

export const SKILL_RECORD_SECTION_LABELS: Readonly<Record<SkillRecordSection, string>> = {
  prompt_trend: "Prompt score by week",
  understanding_trend: "Understanding score by week",
  assessments: "Assessment results",
  projects: "Projects",
  endorsements: "Mentor endorsements",
  graded_sessions: "Graded sessions",
}

export const SKILL_RECORD_DEFAULT_SECTIONS: readonly SkillRecordSection[] = [...SKILL_RECORD_SECTIONS]

export const SKILL_RECORD_FOOTER = "Scores graded by Pendix"
