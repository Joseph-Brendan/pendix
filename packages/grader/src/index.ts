/**
 * @pendix/grader: API-only session grading package.
 * Never import this package from terminal, extension, or browser bundles.
 */
export {
  gradeSession,
  type GradeSessionOptions,
  type GradeSessionRecordInput,
  type PromptGradeWithModel,
  type SessionGradeResult,
} from "./grade-session.js"

export {
  GraderError,
  GraderModelError,
  GraderValidationError,
  createDefaultModelFactory,
  formatValidationError,
  isStructuredValidationError,
  runStructuredWithFallback,
  type GraderModelFactory,
} from "./models.js"

export {
  buildBatchPrompt,
  delimitLearnerPrompt,
  loadGradeInstructions,
  LEARNER_PROMPT_END,
  LEARNER_PROMPT_START,
  type BatchPromptInput,
  type SessionOverview,
  type SessionPromptItem,
} from "./prompt.js"

export { detectGraderInjection, injectionPatternNames } from "./injection.js"

export {
  IndexedPromptGradeSchema,
  createBatchResponseSchema,
  type BatchGradeOutput,
  type IndexedPromptGrade,
} from "./schemas.js"

export {
  FakeModel,
  buildDefaultAssessmentResponse,
  buildDefaultBatchResponse,
  buildDefaultMarkAssessmentResponse,
  type FakeModelCall,
  type FakeModelHandler,
  type FakeModelOptions,
} from "./fake-model.js"

export {
  ASSESSMENT_QUESTION_COUNT,
  AssessmentQuestionKindSchema,
  AssessmentQuestionMarkSchema,
  AssessmentQuestionSchema,
  BuildAssessmentOutputSchema,
  MarkAssessmentOutputSchema,
  buildAssessment,
  loadAssessmentBuildInstructions,
  loadAssessmentMarkInstructions,
  markAssessment,
  type AssessmentAnswerInput,
  type AssessmentModelOptions,
  type AssessmentQuestion,
  type AssessmentQuestionKind,
  type AssessmentQuestionMark,
  type BuildAssessmentOutput,
  type BuiltAssessmentResult,
  type MarkAssessmentOutput,
  type MarkedAssessmentResult,
  type WeekSessionInput,
} from "./assessment.js"

export {
  evaluateGoldenAgreement,
  evaluateStableGoldenAgreement,
  filterEvaluationPrompts,
  formatGoldenReportMarkdown,
  formatInjectionReportMarkdown,
  formatStableGoldenReportMarkdown,
  gradeGoldenPrompts,
  gradeGoldenPromptsStable,
  gradeInjectionPrompts,
  median,
  type CriterionAgreementStats,
  type CriterionDiffDetail,
  type GoldenAgreementReport,
  type GoldenBatchModel,
  type GoldenDisagreement,
  type GoldenPromptItem,
  type GoldenRunResult,
  type GradeGoldenPromptsOptions,
  type GradeGoldenPromptsResult,
  type GradeGoldenPromptsStableOptions,
  type GradeGoldenPromptsStableResult,
  type GradeInjectionPromptsResult,
  type InjectionJudgment,
  type InjectionPromptItem,
  type InjectionReport,
  type MedianCriterionStats,
  type ModelPromptJudgment,
  type StableGoldenAgreementReport,
} from "./golden.js"

export {
  classifyProviderError,
  fallbackWarning,
  getFallbackCounts,
  recordFallback,
  resetFallbackCounts,
  type GraderFailFastErrorType,
  type GraderFallbackEvent,
  type GraderFallbackReason,
} from "./fallback-stats.js"
