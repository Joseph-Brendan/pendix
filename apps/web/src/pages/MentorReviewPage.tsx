import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate, useParams } from "@tanstack/react-router"
import { useEffect } from "react"
import { AppShell } from "../components/AppShell.js"
import { RecordedFeedbackUpload } from "../components/RecordedFeedbackUpload.js"
import { ReviewQueue } from "../components/ReviewQueue.js"
import {
  apiFetch,
  type MeResponse,
  type MentorReviewDetail,
  type MentorReviewAssessment,
} from "../lib/api.js"
import {
  Badge,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Skeleton,
} from "../ui/index.js"

function shortDate(value: string | null): string {
  return value ? value.slice(0, 10) : "Not yet"
}

export function MentorReviewPage() {
  const { reviewId } = useParams({ from: "/mentor/reviews/$reviewId" })
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })
  const detailQuery = useQuery({
    queryKey: ["mentor-review", reviewId],
    queryFn: () => apiFetch<MentorReviewDetail>(`/me/mentor/reviews/${encodeURIComponent(reviewId)}`),
    enabled: Boolean(meQuery.data),
  })

  useEffect(() => {
    if (meQuery.isError) {
      void navigate({ to: "/signin", search: { redirect: `/mentor/reviews/${reviewId}` } })
    }
  }, [meQuery.isError, navigate, reviewId])

  if (meQuery.isLoading || detailQuery.isLoading) {
    return (
      <main className="min-h-screen bg-off-white p-8">
        <Skeleton className="mx-auto h-64 max-w-5xl" />
      </main>
    )
  }
  if (!meQuery.data) return null
  const detail = detailQuery.data
  if (!detail) {
    return (
      <AppShell user={meQuery.data}>
        <EmptyState title="Review not found" description="This weekly review is not available." />
      </AppShell>
    )
  }

  const review = detail.review

  return (
    <AppShell user={meQuery.data}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink">Weekly review for {review.learner_name}</h1>
            <p className="mt-1 text-sm text-muted">
              Week of {review.week_key} · {review.prompt_count} prompts · due {shortDate(review.due_at)}
            </p>
          </div>
          <Badge variant={review.status === "submitted" ? "score" : "neutral"}>{review.status}</Badge>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Learner's weekly check</CardTitle>
            <CardDescription>Assessment answers and scores for the same week.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {detail.assessments.length === 0 ? (
              <p className="text-sm text-muted">No assessment answers for this week.</p>
            ) : (
              detail.assessments.map((assessment) => <AssessmentCard key={assessment.id} assessment={assessment} />)
            )}
          </CardContent>
        </Card>

        {review.status === "pending" ? (
          <ReviewQueue
            endpoint={`/me/mentor/reviews/${encodeURIComponent(review.id)}`}
            title="Prompt review"
            description="Agree or change each criterion. Add one feedback paragraph of at least 40 words. Original AI scores and reasons stay visible."
            showReasons
            batch={{
              feedbackMinWords: detail.feedback_min_words,
              submit: ({ corrections, feedback }) =>
                apiFetch(`/me/mentor/reviews/${encodeURIComponent(review.id)}`, {
                  method: "POST",
                  body: JSON.stringify({ corrections, feedback }),
                }),
              onSaved: async () => {
                await queryClient.invalidateQueries({ queryKey: ["mentor-review", reviewId] })
                await queryClient.invalidateQueries({ queryKey: ["mentor-reviews"] })
              },
            }}
          />
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>{review.status === "submitted" ? "Review submitted" : "Review missed"}</CardTitle>
              <CardDescription>
                {review.status === "submitted"
                  ? `Submitted on ${shortDate(review.submitted_at)}. The learner can see your reviewed grades.`
                  : "This review passed the deadline and is recorded as missed."}
              </CardDescription>
            </CardHeader>
            {review.feedback ? (
              <CardContent>
                <p className="text-sm text-ink">{review.feedback}</p>
              </CardContent>
            ) : null}
          </Card>
        )}

        {review.status === "submitted" ? <RecordedFeedbackUpload reviewId={review.id} /> : null}
      </div>
    </AppShell>
  )
}

function AssessmentCard({ assessment }: { readonly assessment: MentorReviewAssessment }) {
  return (
    <div className="rounded-pendix border border-line bg-off-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-ink">Weekly check</p>
        <Badge variant="score">{assessment.total_score === null ? "Not graded" : `${assessment.total_score}/10`}</Badge>
      </div>
      <p className="mt-1 text-xs text-muted">
        Status: {assessment.status} · due {shortDate(assessment.due_at)} · submitted {shortDate(assessment.submitted_at)}
      </p>
      <div className="mt-3 flex flex-col gap-3">
        {assessment.answers.map((answer) => (
          <div key={answer.question_index} className="rounded-pendix border border-line bg-white p-3 text-sm">
            <p className="font-medium text-ink">{answer.prompt}</p>
            <p className="mt-1 text-muted">Answer: {answer.answer ?? "No answer"}</p>
            <p className="mt-1 text-xs text-muted">
              Score: {answer.score ?? "not marked"}
              {answer.feedback ? ` · ${answer.feedback}` : ""}
            </p>
          </div>
        ))}
      </div>
    </div>
  )
}
