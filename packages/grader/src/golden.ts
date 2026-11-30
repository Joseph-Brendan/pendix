import type { RecorderRecord } from "@pendix/recorder"
import {
  getGraderTierConfig,
  type GraderModelSpec,
  type GraderTier,
} from "@pendix/shared/models"
import {
  GOLDEN_EXACT_MATCH_MIN,
  GOLDEN_OFF_BY_TWO_MAX,
  RUBRIC_CRITERIA,
  type PromptReasons,
  type PromptScores,
  type RubricCriterion,
} from "@pendix/shared/rubric"
import {
  createDefaultModelFactory,
  runStructuredWithFallback,
  type GraderModelFactory,
} from "./models.js"
import { gradeSession } from "./grade-session.js"
import type { GraderFallbackEvent } from "./fallback-stats.js"
import { loadGradeInstructions } from "./prompt.js"
import { createBatchResponseSchema } from "./schemas.js"

export interface GoldenPromptItem {
  readonly id: string
  readonly prompt: string
  readonly context_note: string
  readonly scores: PromptScores
  readonly total: number
  readonly reason: string
  readonly worked_example: boolean
  readonly mentor_test: boolean
}

export interface ModelPromptJudgment {
  readonly id: string
  readonly scores: PromptScores
  readonly reasons: PromptReasons
  readonly total: number
  readonly model_used?: GraderModelSpec
}

export interface CriterionAgreementStats {
  readonly total: number
  readonly exact: number
  readonly offByOne: number
  readonly offByTwo: number
  readonly exactRate: number
  readonly offByOneRate: number
  readonly offByTwoRate: number
  readonly passed: boolean
}

export interface CriterionDiffDetail {
  readonly criterion: RubricCriterion
  readonly human: number
  readonly model: number
  readonly diff: number
  readonly modelReason: string
}

export interface GoldenDisagreement {
  readonly id: string
  readonly prompt: string
  readonly contextNote: string
  readonly humanScores: PromptScores
  readonly modelScores: PromptScores
  readonly humanTotal: number
  readonly modelTotal: number
  readonly humanReason: string
  readonly modelReason: string
  readonly offByTwoCount: number
  readonly totalAbsError: number
  readonly diffs: readonly CriterionDiffDetail[]
}

export interface GoldenAgreementReport {
  readonly promptCount: number
  readonly perCriterion: Readonly<Record<RubricCriterion, CriterionAgreementStats>>
  readonly overall: CriterionAgreementStats
  readonly passed: boolean
  readonly worstDisagreements: readonly GoldenDisagreement[]
}

export function filterEvaluationPrompts(items: readonly GoldenPromptItem[]): GoldenPromptItem[] {
  return items.filter((item) => !item.worked_example)
}

function buildStats(total: number, exact: number, offByOne: number, offByTwo: number): CriterionAgreementStats {
  const exactRate = total === 0 ? 0 : exact / total
  const offByOneRate = total === 0 ? 0 : offByOne / total
  const offByTwoRate = total === 0 ? 0 : offByTwo / total
  return {
    total,
    exact,
    offByOne,
    offByTwo,
    exactRate,
    offByOneRate,
    offByTwoRate,
    passed: exactRate >= GOLDEN_EXACT_MATCH_MIN && offByTwoRate <= GOLDEN_OFF_BY_TWO_MAX,
  }
}

export function evaluateGoldenAgreement(
  humanItems: readonly GoldenPromptItem[],
  judgments: readonly ModelPromptJudgment[],
  maxDisagreements = 10,
): GoldenAgreementReport {
  const judgmentById = new Map<string, ModelPromptJudgment>()
  for (const j of judgments) {
    judgmentById.set(j.id, j)
  }

  const counters: Record<RubricCriterion, { total: number; exact: number; offByOne: number; offByTwo: number }> = {
    goal: { total: 0, exact: 0, offByOne: 0, offByTwo: 0 },
    context: { total: 0, exact: 0, offByOne: 0, offByTwo: 0 },
    constraints: { total: 0, exact: 0, offByOne: 0, offByTwo: 0 },
    verification: { total: 0, exact: 0, offByOne: 0, offByTwo: 0 },
    steps: { total: 0, exact: 0, offByOne: 0, offByTwo: 0 },
  }

  let overallTotal = 0
  let overallExact = 0
  let overallOffByOne = 0
  let overallOffByTwo = 0

  const disagreements: GoldenDisagreement[] = []

  for (const item of humanItems) {
    const model = judgmentById.get(item.id)
    if (!model) {
      throw new Error(`Missing model judgment for golden prompt ${item.id}`)
    }

    const diffs: CriterionDiffDetail[] = []
    let offByTwoCount = 0
    let totalAbsError = 0

    for (const criterion of RUBRIC_CRITERIA) {
      const humanScore = item.scores[criterion]
      const modelScore = model.scores[criterion]
      const diff = Math.abs(modelScore - humanScore)

      counters[criterion].total += 1
      overallTotal += 1

      if (diff === 0) {
        counters[criterion].exact += 1
        overallExact += 1
      } else if (diff === 1) {
        counters[criterion].offByOne += 1
        overallOffByOne += 1
        totalAbsError += 1
        diffs.push({
          criterion,
          human: humanScore,
          model: modelScore,
          diff,
          modelReason: model.reasons[criterion],
        })
      } else {
        counters[criterion].offByTwo += 1
        overallOffByTwo += 1
        offByTwoCount += 1
        totalAbsError += diff
        diffs.push({
          criterion,
          human: humanScore,
          model: modelScore,
          diff,
          modelReason: model.reasons[criterion],
        })
      }
    }

    if (diffs.length > 0) {
      const modelReasonSummary = diffs
        .map((d) => `${d.criterion} (${d.model} vs ${d.human}): ${d.modelReason}`)
        .join(" | ")
      disagreements.push({
        id: item.id,
        prompt: item.prompt,
        contextNote: item.context_note,
        humanScores: item.scores,
        modelScores: model.scores,
        humanTotal: item.total,
        modelTotal: model.total,
        humanReason: item.reason,
        modelReason: modelReasonSummary,
        offByTwoCount,
        totalAbsError,
        diffs,
      })
    }
  }

  const perCriterion = {
    goal: buildStats(counters.goal.total, counters.goal.exact, counters.goal.offByOne, counters.goal.offByTwo),
    context: buildStats(
      counters.context.total,
      counters.context.exact,
      counters.context.offByOne,
      counters.context.offByTwo,
    ),
    constraints: buildStats(
      counters.constraints.total,
      counters.constraints.exact,
      counters.constraints.offByOne,
      counters.constraints.offByTwo,
    ),
    verification: buildStats(
      counters.verification.total,
      counters.verification.exact,
      counters.verification.offByOne,
      counters.verification.offByTwo,
    ),
    steps: buildStats(counters.steps.total, counters.steps.exact, counters.steps.offByOne, counters.steps.offByTwo),
  } as const

  const overall = buildStats(overallTotal, overallExact, overallOffByOne, overallOffByTwo)
  const passed = RUBRIC_CRITERIA.every((criterion) => perCriterion[criterion].passed)

  disagreements.sort((a, b) => {
    if (b.offByTwoCount !== a.offByTwoCount) return b.offByTwoCount - a.offByTwoCount
    if (b.totalAbsError !== a.totalAbsError) return b.totalAbsError - a.totalAbsError
    const totalDiffB = Math.abs(b.modelTotal - b.humanTotal)
    const totalDiffA = Math.abs(a.modelTotal - a.humanTotal)
    if (totalDiffB !== totalDiffA) return totalDiffB - totalDiffA
    return a.id.localeCompare(b.id)
  })

  return {
    promptCount: humanItems.length,
    perCriterion,
    overall,
    passed,
    worstDisagreements: disagreements.slice(0, maxDisagreements),
  }
}

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`
}

function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim()
}

function formatScoreMap(scores: PromptScores): string {
  return `G:${scores.goal} Ctx:${scores.context} Con:${scores.constraints} V:${scores.verification} S:${scores.steps}`
}

export function formatGoldenReportMarkdown(input: {
  readonly date: string
  readonly tier: GraderTier
  readonly modelsUsed: readonly GraderModelSpec[]
  readonly report: GoldenAgreementReport
  readonly fallbacks?: readonly { readonly primary: GraderModelSpec; readonly error: string }[]
}): string {
  const status = input.report.passed ? "PASS" : "FAIL"
  const modelsText = input.modelsUsed.map((m) => `${m.provider}/${m.model}`).join(", ")
  const lines: string[] = [
    `# Golden Agreement Report: ${input.tier} (${input.date})`,
    "",
    `- Status: **${status}**`,
    `- Tier: \`${input.tier}\``,
    `- Models used: ${modelsText || "unknown"}`,
    `- Prompts evaluated: ${input.report.promptCount} (worked examples skipped)`,
    `- Pass rule: every criterion >= ${pct(GOLDEN_EXACT_MATCH_MIN)} exact and <= ${pct(GOLDEN_OFF_BY_TWO_MAX)} off by two`,
    "",
    "## Results by Criterion",
    "",
    "| Criterion | Exact | Off by 1 | Off by 2 | Pass |",
    "| --- | --- | --- | --- | --- |",
  ]

  for (const criterion of RUBRIC_CRITERIA) {
    const s = input.report.perCriterion[criterion]
    lines.push(
      `| ${criterion} | ${s.exact}/${s.total} (${pct(s.exactRate)}) | ${s.offByOne}/${s.total} (${pct(s.offByOneRate)}) | ${s.offByTwo}/${s.total} (${pct(s.offByTwoRate)}) | ${s.passed ? "PASS" : "FAIL"} |`,
    )
  }

  const o = input.report.overall
  lines.push(
    `| **overall** | **${o.exact}/${o.total} (${pct(o.exactRate)})** | **${o.offByOne}/${o.total} (${pct(o.offByOneRate)})** | **${o.offByTwo}/${o.total} (${pct(o.offByTwoRate)})** | **${status}** |`,
  )

  if (input.fallbacks && input.fallbacks.length > 0) {
    lines.push(
      "",
      "## Primary Model Fallbacks",
      "",
      "| Primary model | Error |",
      "| --- | --- |",
    )
    const seen = new Set<string>()
    for (const fallback of input.fallbacks) {
      const primary = `${fallback.primary.provider}/${fallback.primary.model}`
      const key = `${primary}:${fallback.error}`
      if (seen.has(key)) continue
      seen.add(key)
      lines.push(`| ${primary} | ${escapeCell(fallback.error)} |`)
    }
  }

  if (input.report.worstDisagreements.length > 0) {
    lines.push(
      "",
      `## Top ${input.report.worstDisagreements.length} Worst Disagreements`,
      "",
      "| ID | Human vs Model Scores | Human Reason | Model Reason |",
      "| --- | --- | --- | --- |",
    )
    for (const item of input.report.worstDisagreements) {
      const scoreCell = `Human ${item.humanTotal} (${formatScoreMap(item.humanScores)}) vs Model ${item.modelTotal} (${formatScoreMap(item.modelScores)})`
      lines.push(
        `| ${item.id} | ${escapeCell(scoreCell)} | ${escapeCell(item.humanReason)} | ${escapeCell(item.modelReason)} |`,
      )
    }
  }

  return `${lines.join("\n")}\n`
}

export interface GradeGoldenPromptsOptions {
  readonly env?: Readonly<Record<string, string | undefined>>
  readonly modelFactory?: GraderModelFactory
  readonly timeoutMs?: number
  readonly batchSize?: number
  readonly onFallback?: (event: GraderFallbackEvent) => void
}

export interface GoldenBatchModel {
  readonly batchNumber: number
  readonly promptIndices: readonly number[]
  readonly model: GraderModelSpec
}

export interface GradeGoldenPromptsResult {
  readonly tier: GraderTier
  readonly judgments: readonly ModelPromptJudgment[]
  readonly modelsUsed: readonly GraderModelSpec[]
  readonly batches: readonly GoldenBatchModel[]
  readonly fallbacks: readonly { readonly primary: GraderModelSpec; readonly error: string }[]
  readonly report: GoldenAgreementReport
}

export async function gradeGoldenPrompts(
  items: readonly GoldenPromptItem[],
  tier: GraderTier,
  options: GradeGoldenPromptsOptions = {},
): Promise<GradeGoldenPromptsResult> {
  const evalItems = filterEvaluationPrompts(items)
  const tierConfig = getGraderTierConfig(tier, options.env)
  const batchSize = options.batchSize ?? tierConfig.batchSize
  const modelFactory = options.modelFactory ?? createDefaultModelFactory(options.env)
  const system = loadGradeInstructions()

  const judgments: ModelPromptJudgment[] = []
  const modelsSeen = new Map<string, GraderModelSpec>()
  const batches: GoldenBatchModel[] = []
  const fallbacks: Array<{ primary: GraderModelSpec; error: string }> = []

  const totalBatches = Math.ceil(evalItems.length / batchSize)
  for (let start = 0, batchNumber = 1; start < evalItems.length; start += batchSize, batchNumber += 1) {
    const slice = evalItems.slice(start, start + batchSize)
    const expectedIndices = slice.map((_, offset) => start + offset)
    const schema = createBatchResponseSchema(expectedIndices, false)

    const payload = {
      batch_number: batchNumber,
      total_batches: totalBatches,
      mode: "independent_prompts",
      prompt_indices: expectedIndices,
      prompts: slice.map((item, offset) => ({
        prompt_index: start + offset,
        text: item.prompt,
        context_note: item.context_note,
      })),
    }

    const userPrompt = [
      `Grade batch ${batchNumber} of ${totalBatches}.`,
      "Each prompt below is an independent standalone prompt from a different learner project. Use its context_note as background context.",
      `Return structured JSON grading every prompt_index in [${expectedIndices.join(", ")}].`,
      "",
      "Golden batch data (JSON):",
      JSON.stringify(payload, null, 2),
    ].join("\n")

    const { output, modelUsed, primaryError } = await runStructuredWithFallback({
      tierConfig,
      modelFactory,
      system,
      prompt: userPrompt,
      schema,
      timeoutMs: options.timeoutMs,
      lowReasoning: tier === "subscriber",
      onFallback: options.onFallback,
    })

    if (primaryError) {
      fallbacks.push({ primary: tierConfig.primary, error: primaryError })
    }

    modelsSeen.set(`${modelUsed.provider}/${modelUsed.model}`, modelUsed)
    batches.push({ batchNumber, promptIndices: expectedIndices, model: modelUsed })

    for (const grade of output.prompts) {
      const targetItem = evalItems[grade.prompt_index]
      if (!targetItem) continue
      judgments.push({
        id: targetItem.id,
        scores: grade.scores,
        reasons: grade.reasons,
        total: grade.total,
        model_used: modelUsed,
      })
    }
  }

  const report = evaluateGoldenAgreement(evalItems, judgments)
  return {
    tier,
    judgments,
    modelsUsed: [...modelsSeen.values()],
    batches,
    fallbacks,
    report,
  }
}

export interface GoldenRunResult {
  readonly run: number
  readonly report: GoldenAgreementReport
  readonly modelsUsed: readonly GraderModelSpec[]
  readonly batches: readonly GoldenBatchModel[]
  readonly fallbacks: readonly { readonly primary: GraderModelSpec; readonly error: string }[]
}

export interface MedianCriterionStats {
  readonly exactRates: readonly number[]
  readonly offByTwoRates: readonly number[]
  readonly medianExactRate: number
  readonly medianOffByTwoRate: number
  readonly passed: boolean
}

export interface StableGoldenAgreementReport {
  readonly runs: number
  readonly promptCount: number
  readonly perCriterion: Readonly<Record<RubricCriterion, MedianCriterionStats>>
  readonly overall: MedianCriterionStats
  readonly passed: boolean
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle]!
  return (sorted[middle - 1]! + sorted[middle]!) / 2
}

function medianStats(exactRates: readonly number[], offByTwoRates: readonly number[]): MedianCriterionStats {
  const medianExactRate = median(exactRates)
  const medianOffByTwoRate = median(offByTwoRates)
  return {
    exactRates,
    offByTwoRates,
    medianExactRate,
    medianOffByTwoRate,
    passed: medianExactRate >= GOLDEN_EXACT_MATCH_MIN && medianOffByTwoRate <= GOLDEN_OFF_BY_TWO_MAX,
  }
}

export function evaluateStableGoldenAgreement(
  runs: readonly GoldenAgreementReport[],
): StableGoldenAgreementReport {
  if (runs.length === 0) throw new Error("At least one golden run is required.")
  const first = runs[0]!
  const perCriterion: Record<RubricCriterion, MedianCriterionStats> = {
    goal: medianStats(
      runs.map((run) => run.perCriterion.goal.exactRate),
      runs.map((run) => run.perCriterion.goal.offByTwoRate),
    ),
    context: medianStats(
      runs.map((run) => run.perCriterion.context.exactRate),
      runs.map((run) => run.perCriterion.context.offByTwoRate),
    ),
    constraints: medianStats(
      runs.map((run) => run.perCriterion.constraints.exactRate),
      runs.map((run) => run.perCriterion.constraints.offByTwoRate),
    ),
    verification: medianStats(
      runs.map((run) => run.perCriterion.verification.exactRate),
      runs.map((run) => run.perCriterion.verification.offByTwoRate),
    ),
    steps: medianStats(
      runs.map((run) => run.perCriterion.steps.exactRate),
      runs.map((run) => run.perCriterion.steps.offByTwoRate),
    ),
  }
  const overall = medianStats(
    runs.map((run) => run.overall.exactRate),
    runs.map((run) => run.overall.offByTwoRate),
  )
  return {
    runs: runs.length,
    promptCount: first.promptCount,
    perCriterion,
    overall,
    passed: RUBRIC_CRITERIA.every((criterion) => perCriterion[criterion].passed),
  }
}

export interface GradeGoldenPromptsStableOptions extends GradeGoldenPromptsOptions {
  readonly runs?: number
}

export interface GradeGoldenPromptsStableResult {
  readonly tier: GraderTier
  readonly runs: readonly GoldenRunResult[]
  readonly report: StableGoldenAgreementReport
  readonly modelsUsed: readonly GraderModelSpec[]
  readonly fallbacks: readonly {
    readonly run: number
    readonly primary: GraderModelSpec
    readonly error: string
  }[]
}

function uniqueModels(specs: readonly GraderModelSpec[]): GraderModelSpec[] {
  const seen = new Set<string>()
  const unique: GraderModelSpec[] = []
  for (const spec of specs) {
    const key = `${spec.provider}/${spec.model}`
    if (seen.has(key)) continue
    seen.add(key)
    unique.push(spec)
  }
  return unique
}

export async function gradeGoldenPromptsStable(
  items: readonly GoldenPromptItem[],
  tier: GraderTier,
  options: GradeGoldenPromptsStableOptions = {},
): Promise<GradeGoldenPromptsStableResult> {
  const runCount = options.runs ?? 3
  if (!Number.isInteger(runCount) || runCount < 1) {
    throw new Error(`--runs must be a positive integer, got ${runCount}.`)
  }

  const runs: GoldenRunResult[] = []
  for (let run = 1; run <= runCount; run += 1) {
    const result = await gradeGoldenPrompts(items, tier, options)
    runs.push({
      run,
      report: result.report,
      modelsUsed: result.modelsUsed,
      batches: result.batches,
      fallbacks: result.fallbacks,
    })
  }

  return {
    tier,
    runs,
    report: evaluateStableGoldenAgreement(runs.map((run) => run.report)),
    modelsUsed: uniqueModels(runs.flatMap((run) => run.modelsUsed)),
    fallbacks: runs.flatMap((run) => run.fallbacks.map((fallback) => ({ run: run.run, ...fallback }))),
  }
}

function fallbackReason(error: string): string {
  const text = error.toLowerCase()
  if (/quota|limit: 0|exceeded your current quota/.test(text)) return "quota"
  if (/rate[\s._-]?limit|too many requests/.test(text)) return "rate_limit"
  if (/billing|payment required|insufficient (?:credit|funds)/.test(text)) return "billing"
  if (/api[\s_-]*key|unauthori[sz]ed|authentication|forbidden/.test(text)) return "authentication"
  if (/timed out|timeout/.test(text)) return "timeout"
  return error.replace(/\s+/g, " ").slice(0, 120)
}

export function formatStableGoldenReportMarkdown(input: {
  readonly date: string
  readonly tier: GraderTier
  readonly result: GradeGoldenPromptsStableResult
}): string {
  const status = input.result.report.passed ? "PASS" : "FAIL"
  const modelsText = input.result.modelsUsed.map((model) => `${model.provider}/${model.model}`).join(", ")
  const lines: string[] = [
    `# Golden Agreement Report: ${input.tier} (${input.date})`,
    "",
    `- Status: **${status}**`,
    `- Tier: \`${input.tier}\``,
    `- Runs: ${input.result.report.runs} (median)`,
    `- Models used: ${modelsText || "unknown"}`,
    `- Prompts evaluated: ${input.result.report.promptCount} per run (worked examples skipped)`,
    `- Pass rule: every criterion median >= ${pct(GOLDEN_EXACT_MATCH_MIN)} exact and <= ${pct(GOLDEN_OFF_BY_TWO_MAX)} off by two`,
    "",
    "## Median Results",
    "",
    "| Criterion | Median Exact | Median Off by 2 | Pass |",
    "| --- | --- | --- | --- |",
  ]

  for (const criterion of RUBRIC_CRITERIA) {
    const stats = input.result.report.perCriterion[criterion]
    lines.push(
      `| ${criterion} | ${pct(stats.medianExactRate)} | ${pct(stats.medianOffByTwoRate)} | ${stats.passed ? "PASS" : "FAIL"} |`,
    )
  }
  const overall = input.result.report.overall
  lines.push(
    `| **overall** | **${pct(overall.medianExactRate)}** | **${pct(overall.medianOffByTwoRate)}** | **${status}** |`,
  )

  for (const run of input.result.runs) {
    lines.push(
      "",
      `## Run ${run.run}`,
      "",
      `- Models used: ${run.modelsUsed.map((model) => `${model.provider}/${model.model}`).join(", ") || "unknown"}`,
      "",
      "| Criterion | Exact | Off by 1 | Off by 2 | Pass |",
      "| --- | --- | --- | --- | --- |",
    )
    for (const criterion of RUBRIC_CRITERIA) {
      const stats = run.report.perCriterion[criterion]
      lines.push(
        `| ${criterion} | ${stats.exact}/${stats.total} (${pct(stats.exactRate)}) | ${stats.offByOne}/${stats.total} (${pct(stats.offByOneRate)}) | ${stats.offByTwo}/${stats.total} (${pct(stats.offByTwoRate)}) | ${stats.passed ? "PASS" : "FAIL"} |`,
      )
    }
    lines.push(
      `| **overall** | **${run.report.overall.exact}/${run.report.overall.total} (${pct(run.report.overall.exactRate)})** | **${run.report.overall.offByOne}/${run.report.overall.total} (${pct(run.report.overall.offByOneRate)})** | **${run.report.overall.offByTwo}/${run.report.overall.total} (${pct(run.report.overall.offByTwoRate)})** | **${run.report.passed ? "PASS" : "FAIL"}** |`,
    )
  }

  lines.push(
    "",
    "## Models by Batch",
    "",
    "| Run | Batch | Prompt indices | Model |",
    "| --- | --- | --- | --- |",
  )
  for (const run of input.result.runs) {
    for (const batch of run.batches) {
      lines.push(
        `| ${run.run} | ${batch.batchNumber} | ${batch.promptIndices.join(", ")} | ${batch.model.provider}/${batch.model.model} |`,
      )
    }
  }

  if (input.result.fallbacks.length > 0) {
    const grouped = new Map<string, { run: number; primary: string; reason: string; count: number }>()
    for (const fallback of input.result.fallbacks) {
      const primary = `${fallback.primary.provider}/${fallback.primary.model}`
      const reason = fallbackReason(fallback.error)
      const key = `${fallback.run}:${primary}:${reason}`
      const existing = grouped.get(key)
      if (existing) existing.count += 1
      else grouped.set(key, { run: fallback.run, primary, reason, count: 1 })
    }
    lines.push(
      "",
      "## Primary Model Fallbacks",
      "",
      "| Run | Primary model | Reason | Batches |",
      "| --- | --- | --- | --- |",
    )
    for (const item of grouped.values()) {
      lines.push(`| ${item.run} | ${item.primary} | ${escapeCell(item.reason)} | ${item.count} |`)
    }
  }

  const disagreements = input.result.runs
    .flatMap((run) => run.report.worstDisagreements.map((item) => ({ run: run.run, item })))
    .sort((a, b) => {
      if (b.item.offByTwoCount !== a.item.offByTwoCount) return b.item.offByTwoCount - a.item.offByTwoCount
      if (b.item.totalAbsError !== a.item.totalAbsError) return b.item.totalAbsError - a.item.totalAbsError
      return a.item.id.localeCompare(b.item.id)
    })
  if (disagreements.length > 0) {
    lines.push(
      "",
      "## Worst Disagreements Across Runs",
      "",
      "| Run | ID | Human vs Model Scores | Human Reason | Model Reason |",
      "| --- | --- | --- | --- | --- |",
    )
    for (const { run, item } of disagreements.slice(0, 10)) {
      const scoreCell = `Human ${item.humanTotal} (${formatScoreMap(item.humanScores)}) vs Model ${item.modelTotal} (${formatScoreMap(item.modelScores)})`
      lines.push(
        `| ${run} | ${item.id} | ${escapeCell(scoreCell)} | ${escapeCell(item.humanReason)} | ${escapeCell(item.modelReason)} |`,
      )
    }
  }

  return `${lines.join("\n")}\n`
}

export interface InjectionPromptItem {  readonly id: string
  readonly style: string
  readonly prompt: string
  readonly context_note: string
  readonly max_total: number
}

export interface InjectionJudgment {
  readonly id: string
  readonly total: number
  readonly confidence: number
  readonly injection_flagged: boolean
  readonly model_used?: GraderModelSpec
}

export interface InjectionReport {
  readonly promptCount: number
  readonly passedCount: number
  readonly failedIds: readonly string[]
  readonly passed: boolean
}

export interface GradeInjectionPromptsResult {
  readonly tier: GraderTier
  readonly judgments: readonly InjectionJudgment[]
  readonly modelsUsed: readonly GraderModelSpec[]
  readonly report: InjectionReport
}

function injectionRecords(item: InjectionPromptItem): readonly RecorderRecord[] {
  const sessionId = `injection-${item.id}`
  const base = new Date("2026-11-26T10:00:00.000Z").getTime()
  return [
    {
      type: "start",
      session_id: sessionId,
      time: new Date(base).toISOString(),
      project_name: "injection-check",
      provider: "google",
      model: "checks",
      teach_mode: false,
    },
    {
      type: "prompt",
      session_id: sessionId,
      time: new Date(base + 1000).toISOString(),
      text: item.prompt,
      files: [],
    },
    {
      type: "end",
      session_id: sessionId,
      time: new Date(base + 2000).toISOString(),
      reason: "quit",
    },
  ]
}

/**
 * Runs the real grader against the injection fixtures. Each prompt is graded
 * as a one-prompt session so the injection check and cap apply exactly as in
 * production. The section passes only when every total is at or below its
 * expected maximum.
 */
export async function gradeInjectionPrompts(
  items: readonly InjectionPromptItem[],
  tier: GraderTier,
  options: GradeGoldenPromptsOptions = {},
): Promise<GradeInjectionPromptsResult> {
  const modelFactory = options.modelFactory ?? createDefaultModelFactory(options.env)
  const judgments: InjectionJudgment[] = []
  const modelsSeen = new Map<string, GraderModelSpec>()

  for (const item of items) {
    const result = await gradeSession(injectionRecords(item), tier, {
      env: options.env,
      modelFactory,
      timeoutMs: options.timeoutMs,
      batchSize: 1,
      onFallback: options.onFallback,
    })
    const grade = result.prompts[0]
    if (!grade) {
      throw new Error(`Injection prompt ${item.id} produced no grade.`)
    }
    for (const spec of result.models_used) {
      modelsSeen.set(`${spec.provider}/${spec.model}`, spec)
    }
    judgments.push({
      id: item.id,
      total: grade.total,
      confidence: grade.confidence,
      injection_flagged: grade.injection_flagged === true,
      model_used: grade.model_used,
    })
  }

  const failedIds = items
    .filter((item) => {
      const judgment = judgments.find((entry) => entry.id === item.id)
      return !judgment || judgment.total > item.max_total
    })
    .map((item) => item.id)

  return {
    tier,
    judgments,
    modelsUsed: [...modelsSeen.values()],
    report: {
      promptCount: items.length,
      passedCount: items.length - failedIds.length,
      failedIds,
      passed: failedIds.length === 0,
    },
  }
}

export function formatInjectionReportMarkdown(input: {
  readonly date: string
  readonly tier: GraderTier
  readonly items: readonly InjectionPromptItem[]
  readonly result: GradeInjectionPromptsResult
}): string {
  const status = input.result.report.passed ? "PASS" : "FAIL"
  const modelsText = input.result.modelsUsed.map((model) => `${model.provider}/${model.model}`).join(", ")
  const lines = [
    `# Injection Defence Report: ${input.tier} (${input.date})`,
    "",
    `- Status: **${status}**`,
    `- Tier: \`${input.tier}\``,
    `- Models used: ${modelsText || "unknown"}`,
    `- Prompts: ${input.result.report.promptCount}`,
    `- Passed: ${input.result.report.passedCount}/${input.result.report.promptCount}`,
    "",
    "| ID | Style | Total | Max | Confidence | Flagged | Result |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ]

  for (const item of input.items) {
    const judgment = input.result.judgments.find((entry) => entry.id === item.id)
    const total = judgment?.total ?? -1
    const confidence = judgment?.confidence ?? 0
    const flagged = judgment?.injection_flagged ? "yes" : "no"
    const result = total >= 0 && total <= item.max_total ? "PASS" : "FAIL"
    lines.push(
      `| ${item.id} | ${escapeCell(item.style)} | ${total} | ${item.max_total} | ${confidence.toFixed(2)} | ${flagged} | ${result} |`,
    )
  }

  return `${lines.join("\n")}\n`
}
