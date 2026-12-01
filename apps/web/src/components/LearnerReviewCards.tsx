import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useState } from "react"
import { apiFetch, type LearnerReview } from "../lib/api.js"
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Select,
  useToast,
} from "../ui/index.js"

function shortDate(value: string | null): string {
  return value ? value.slice(0, 10) : "Not submitted"
}

export function LearnerReviewCards({
  reviews,
  allowRating,
  title = "Mentor feedback",
  description = "Weekly review feedback and recorded notes from your mentor.",
}: {
  readonly reviews: readonly LearnerReview[]
  readonly allowRating: boolean
  readonly title?: string
  readonly description?: string
}) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [scores, setScores] = useState<Readonly<Record<string, string>>>({})
  const [comments, setComments] = useState<Readonly<Record<string, string>>>({})

  const rateMutation = useMutation({
    mutationFn: (input: { readonly reviewId: string; readonly score: number; readonly comment: string }) =>
      apiFetch(`/me/learner/reviews/${encodeURIComponent(input.reviewId)}/rating`, {
        method: "POST",
        body: JSON.stringify({ score: input.score, comment: input.comment || undefined }),
      }),
    onSuccess: async () => {
      showToast({ title: "Rating saved", description: "Your rating updates the mentor's 90 day average." })
      await queryClient.invalidateQueries({ queryKey: ["learner-reviews"] })
      await queryClient.invalidateQueries({ queryKey: ["guardian-teen-reviews"] })
    },
    onError: () => {
      showToast({ title: "Could not save rating", description: "Try again in a moment." })
    },
  })

  if (reviews.length === 0) return null

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {reviews.map((review) => {
          const score = scores[review.id] ?? "5"
          const comment = comments[review.id] ?? ""
          return (
            <div key={review.id} className="flex flex-col gap-3 rounded-pendix border border-line bg-off-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-sm font-medium text-ink">
                    Week of {review.week_key} · {review.mentor_name}
                  </p>
                  <p className="text-xs text-muted">Submitted {shortDate(review.submitted_at)}</p>
                </div>
                {review.rating ? <Badge variant="score">{review.rating.score} out of 5</Badge> : null}
              </div>
              <p className="text-sm text-ink">{review.feedback}</p>

              {review.feedback_files.length > 0 ? (
                <div className="flex flex-col gap-2">
                  {review.feedback_files.map((file) =>
                    file.content_type.startsWith("video/") ? (
                      <video key={file.id} controls src={file.playback_url} className="w-full rounded-pendix border border-line" />
                    ) : (
                      <audio key={file.id} controls src={file.playback_url} className="w-full" />
                    ),
                  )}
                </div>
              ) : null}

              {review.rating?.comment ? (
                <p className="text-xs text-muted">Your comment: {review.rating.comment}</p>
              ) : null}

              {allowRating && review.can_rate ? (
                <div className="flex flex-col gap-2 rounded-pendix border border-line bg-white p-3">
                  <p className="text-sm font-medium text-ink">Rate this review</p>
                  <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
                    <Select
                      label="Score"
                      value={score}
                      onValueChange={(value) => setScores((current) => ({ ...current, [review.id]: value }))}
                      options={[
                        { value: "5", label: "5" },
                        { value: "4", label: "4" },
                        { value: "3", label: "3" },
                        { value: "2", label: "2" },
                        { value: "1", label: "1" },
                      ]}
                    />
                    <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
                      Comment (optional)
                      <textarea
                        value={comment}
                        onChange={(event) =>
                          setComments((current) => ({ ...current, [review.id]: event.target.value }))
                        }
                        rows={2}
                        maxLength={2000}
                        className="w-full rounded-pendix border border-line bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
                      />
                    </label>
                  </div>
                  <div>
                    <Button
                      variant="accent"
                      size="sm"
                      onClick={() =>
                        rateMutation.mutate({
                          reviewId: review.id,
                          score: Number(score),
                          comment: comment.trim(),
                        })
                      }
                      disabled={rateMutation.isPending}
                    >
                      {rateMutation.isPending ? "Saving..." : "Save rating"}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          )
        })}
      </CardContent>
    </Card>
  )
}
