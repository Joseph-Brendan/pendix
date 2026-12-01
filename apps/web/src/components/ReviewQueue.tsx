import { RUBRIC_CRITERIA, type PromptScores, type RubricCriterion } from "@pendix/shared/rubric"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { apiFetch, type ReviewQueueItem, type ReviewQueueResponse } from "../lib/api.js"
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Select,
  Skeleton,
  useToast,
} from "../ui/index.js"

export interface ReviewQueueProps {
  readonly endpoint: string
  readonly title?: string
  readonly description?: string
}

interface Draft {
  readonly scores: PromptScores
  readonly feedback: string
}

function scoreOptions() {
  return [
    { value: "0", label: "0" },
    { value: "1", label: "1" },
    { value: "2", label: "2" },
  ]
}

function draftFor(item: ReviewQueueItem): Draft {
  return { scores: { ...item.scores }, feedback: "" }
}

export function ReviewQueue({ endpoint, title = "Review queue", description }: ReviewQueueProps) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [drafts, setDrafts] = useState<Readonly<Record<string, Draft>>>({})

  const queueQuery = useQuery({
    queryKey: ["review-queue", endpoint],
    queryFn: () => apiFetch<ReviewQueueResponse>(endpoint),
  })

  useEffect(() => {
    if (!queueQuery.data) return
    setDrafts((current) => {
      const next: Record<string, Draft> = {}
      for (const item of queueQuery.data.items) {
        next[item.grade_id] = current[item.grade_id] ?? draftFor(item)
      }
      return next
    })
  }, [queueQuery.data])

  const saveMutation = useMutation({
    mutationFn: (input: { readonly gradeId: string; readonly draft: Draft }) =>
      apiFetch(`${endpoint}/${encodeURIComponent(input.gradeId)}`, {
        method: "POST",
        body: JSON.stringify({
          scores: input.draft.scores,
          feedback: input.draft.feedback.trim(),
        }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["review-queue", endpoint] })
      showToast({
        title: "Review saved",
        description: "The original grade is kept and your correction is stored with your name and time.",
      })
    },
    onError: () => {
      showToast({ title: "Could not save review", description: "Write a feedback paragraph and try again." })
    },
  })

  function updateScore(item: ReviewQueueItem, criterion: RubricCriterion, value: string) {
    setDrafts((current) => {
      const draft = current[item.grade_id] ?? draftFor(item)
      return {
        ...current,
        [item.grade_id]: {
          ...draft,
          scores: { ...draft.scores, [criterion]: Number(value) },
        },
      }
    })
  }

  function updateFeedback(item: ReviewQueueItem, feedback: string) {
    setDrafts((current) => {
      const draft = current[item.grade_id] ?? draftFor(item)
      return { ...current, [item.grade_id]: { ...draft, feedback } }
    })
  }

  function agreeWithAll(item: ReviewQueueItem) {
    setDrafts((current) => ({
      ...current,
      [item.grade_id]: { scores: { ...item.scores }, feedback: current[item.grade_id]?.feedback ?? "" },
    }))
  }

  const items = queueQuery.data?.items ?? []

  return (
    <section className="flex flex-col gap-4" aria-label={title}>
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-ink">{title}</h2>
        <p className="mt-1 text-sm text-muted">
          {description ?? "Up to 10 flagged prompts per member each week. Agree or change each criterion and leave one feedback paragraph."}
        </p>
      </div>

      {queueQuery.isLoading ? <Skeleton className="h-40 w-full" /> : null}

      {!queueQuery.isLoading && items.length === 0 ? (
        <EmptyState
          title="No flagged prompts this week"
          description="New flags appear here when a member's grade is low confidence, low scoring or disputed."
        />
      ) : null}

      {items.map((item) => {
        const draft = drafts[item.grade_id] ?? draftFor(item)
        return (
          <Card key={item.grade_id}>
            <CardHeader>
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle>
                  {item.member_name}: prompt {item.prompt_index + 1}
                </CardTitle>
                {item.disputed ? <Badge variant="teach">disputed</Badge> : null}
                <Badge variant="neutral">{item.total}/10</Badge>
              </div>
              <CardDescription>
                {item.project_title} · confidence {Math.round(item.confidence * 100)}%
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <p className="rounded-pendix border border-line bg-off-white p-3 text-sm text-ink">
                {item.prompt_text}
              </p>

              <div className="grid gap-3 sm:grid-cols-5">
                {RUBRIC_CRITERIA.map((criterion) => (
                  <div key={criterion} className="flex flex-col gap-1">
                    <span className="text-xs font-medium uppercase tracking-wide text-muted">{criterion}</span>
                    <span className="text-sm text-ink">Original {item.scores[criterion]}</span>
                    <Select
                      label={`${criterion} score`}
                      value={String(draft.scores[criterion])}
                      onValueChange={(value) => updateScore(item, criterion, value)}
                      options={scoreOptions()}
                    />
                  </div>
                ))}
              </div>

              <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
                Feedback paragraph
                <textarea
                  value={draft.feedback}
                  onChange={(event) => updateFeedback(item, event.target.value)}
                  rows={4}
                  className="w-full rounded-pendix border border-line bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
                  placeholder="Explain the correction in one short paragraph."
                />
              </label>

              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => agreeWithAll(item)}>
                  Agree with all
                </Button>
                <Button
                  variant="accent"
                  onClick={() => saveMutation.mutate({ gradeId: item.grade_id, draft })}
                  disabled={saveMutation.isPending || draft.feedback.trim().length === 0}
                >
                  {saveMutation.isPending ? "Saving..." : "Save review"}
                </Button>
              </div>
            </CardContent>
          </Card>
        )
      })}
    </section>
  )
}
