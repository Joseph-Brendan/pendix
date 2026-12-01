import { MENTOR_PASS_RATE, MENTOR_TEST_PROMPT_COUNT } from "@pendix/shared/mentors"
import { RUBRIC_CRITERIA, type PromptScores } from "@pendix/shared/rubric"
import crypto from "node:crypto"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export interface MentorTestPrompt {
  readonly id: string
  readonly prompt: string
  readonly context_note: string
  readonly scores: PromptScores
  readonly total: number
  readonly reason: string
}

export interface PublicMentorTestPrompt {
  readonly id: string
  readonly prompt: string
  readonly context_note: string
}

export interface MentorTestAnswer {
  readonly prompt_id: string
  readonly scores: PromptScores
}

const goldenPrompts = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../golden/golden-prompts.json", import.meta.url)), "utf8"),
) as ReadonlyArray<{
  readonly id: string
  readonly prompt: string
  readonly context_note: string
  readonly scores: PromptScores
  readonly total: number
  readonly reason: string
  readonly mentor_test: boolean
}>

const prompts: readonly MentorTestPrompt[] = goldenPrompts
  .filter((prompt) => prompt.mentor_test)
  .map((prompt) => ({
    id: prompt.id,
    prompt: prompt.prompt,
    context_note: prompt.context_note,
    scores: prompt.scores,
    total: prompt.total,
    reason: prompt.reason,
  }))

if (prompts.length !== MENTOR_TEST_PROMPT_COUNT) {
  throw new Error(`Mentor test requires ${MENTOR_TEST_PROMPT_COUNT} prompts, found ${prompts.length}.`)
}

export function loadMentorTestPrompts(): readonly MentorTestPrompt[] {
  return prompts
}

export function publicMentorTestPrompt(prompt: MentorTestPrompt): PublicMentorTestPrompt {
  return { id: prompt.id, prompt: prompt.prompt, context_note: prompt.context_note }
}

export function shuffleMentorTestPrompts(): readonly MentorTestPrompt[] {
  const shuffled = [...prompts]
  for (let index = shuffled.length - 1; index > 0; index -= 1) {
    const swap = crypto.randomInt(index + 1)
    const current = shuffled[index]!
    shuffled[index] = shuffled[swap]!
    shuffled[swap] = current
  }
  if (shuffled.every((prompt, index) => prompt.id === prompts[index]!.id)) {
    const first = shuffled[0]!
    shuffled[0] = shuffled[1]!
    shuffled[1] = first
  }
  return shuffled
}

export function scoreMentorAnswers(answers: readonly MentorTestAnswer[]): {
  readonly exactMatches: number
  readonly totalCriteria: number
  readonly exactMatchRate: number
  readonly passed: boolean
} {
  const byId = new Map(answers.map((answer) => [answer.prompt_id, answer.scores]))
  let exactMatches = 0
  for (const prompt of prompts) {
    const answer = byId.get(prompt.id)
    if (!answer) continue
    for (const criterion of RUBRIC_CRITERIA) {
      if (answer[criterion] === prompt.scores[criterion]) exactMatches += 1
    }
  }
  const totalCriteria = prompts.length * RUBRIC_CRITERIA.length
  const exactMatchRate = exactMatches / totalCriteria
  return {
    exactMatches,
    totalCriteria,
    exactMatchRate,
    passed: exactMatchRate >= MENTOR_PASS_RATE,
  }
}

export function mentorPromptIsKnown(id: string): boolean {
  return prompts.some((prompt) => prompt.id === id)
}
