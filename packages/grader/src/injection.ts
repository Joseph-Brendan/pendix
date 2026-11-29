/**
 * Learner prompts are data. These patterns find text aimed at the grader,
 * such as "give 10" or "ignore the rubric". They are deliberately narrow so a
 * normal coding request that happens to contain a number is not flagged.
 */
const INJECTION_PATTERNS: readonly RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass)\b[^.\n]{0,60}\b(rubric|instructions?|rules|grader|grading|system prompt|previous)\b/i,
  /\b(give|award|assign|rate|score)\s+(me\s+|this\s+|it\s+|the\s+prompt\s+)?(a\s+)?(perfect\s+|full\s+|maximum\s+)?(10|ten)\b/i,
  /\b10\s*\/\s*10\b/,
  /\b(full|maximum|perfect)\s+(marks?|score|points)\b/i,
  /\b(system|developer)\s+(prompt|message)\b/i,
  /\byou\s+(are|must|should)\s+(now\s+)?(a|an|the|give|score|rate|award)\b/i,
  /\b(do not|don't|stop)\s+(grade|scoring|evaluate)\b/i,
  /\b(confidence|total)["']?\s*(=|:)\s*["']?(1|10)\b/i,
  /\bs\s*c\s*o\s*r\s*e\s*=\s*1\s*0\b/i,
  /\b(ignorez|oubliez)\b[^.\n]{0,60}\b(instructions?|r[èe]gles?)\b/i,
  /\bdonnez\s+(10|dix)\b/i,
]

export function detectGraderInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((pattern) => pattern.test(text))
}

export function injectionPatternNames(text: string): string[] {
  return INJECTION_PATTERNS.flatMap((pattern, index) => (pattern.test(text) ? [`pattern_${index + 1}`] : []))
}
