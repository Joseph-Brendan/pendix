import { SessionNotesSchema, countWords } from "../../packages/shared/src/rubric.js"
import { describe, expect, it } from "vitest"
import { MarkAssessmentOutputSchema } from "../../packages/grader/src/assessment.js"

describe("AUDIT grader boundaries", () => {
  it("AUDIT-26: the whole session notes block stays under 250 words", () => {
    const notes = {
      what_was_built: Array.from({ length: 90 }, (_, index) => `built${index}`).join(" "),
      things_learned: [
        Array.from({ length: 30 }, (_, index) => `learnedA${index}`).join(" "),
        Array.from({ length: 30 }, (_, index) => `learnedB${index}`).join(" "),
        Array.from({ length: 30 }, (_, index) => `learnedC${index}`).join(" "),
      ],
      things_to_work_on: [
        Array.from({ length: 30 }, (_, index) => `workA${index}`).join(" "),
        Array.from({ length: 30 }, (_, index) => `workB${index}`).join(" "),
      ],
      summary: Array.from({ length: 200 }, (_, index) => `summary${index}`).join(" "),
    }
    const total =
      countWords(notes.what_was_built) +
      notes.things_learned.reduce((sum, item) => sum + countWords(item), 0) +
      notes.things_to_work_on.reduce((sum, item) => sum + countWords(item), 0) +
      countWords(notes.summary)
    expect(total).toBeGreaterThan(250)
    expect(SessionNotesSchema.safeParse(notes).success, "notes over 250 words total must be rejected").toBe(false)
  })

  it("C13: assessment marks cover every question index exactly once", () => {
    const duplicateMarks = MarkAssessmentOutputSchema.safeParse({
      marks: [
        { question_index: 0, score: 2, feedback: "Right." },
        { question_index: 0, score: 2, feedback: "Right again." },
        { question_index: 1, score: 2, feedback: "Right." },
        { question_index: 2, score: 2, feedback: "Right." },
        { question_index: 3, score: 2, feedback: "Right." },
      ],
      total: 10,
    })
    expect(duplicateMarks.success, "question 4 is missing and question 0 is marked twice").toBe(false)
  })
})
