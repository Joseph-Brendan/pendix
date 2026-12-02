import { mentorStackLabel } from "@pendix/shared/mentors"
import { CREDIT_COSTS, CREDIT_PACKS, FAIR_USE_GRADED_SESSIONS_PER_MONTH, PLANS } from "@pendix/shared/plans"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { AppShell } from "../components/AppShell.js"
import { LearnerReviewCards } from "../components/LearnerReviewCards.js"
import {
  ApiClientError,
  apiFetch,
  formatMoney,
  type DashboardResponse,
  type GuardianTeenSummary,
  type LearnerReview,
  type MeResponse,
  type MentorReviewSummary,
  type MentorSpotCheck,
  type ProfileResponse,
} from "../lib/api.js"
import { sessionSourceLabel } from "../lib/session-source.js"
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  Input,
  Select,
  Skeleton,
  useToast,
} from "../ui/index.js"

function formatShortDate(iso: string): string {
  return iso.slice(0, 10)
}

export function HomePage() {
  const navigate = useNavigate()
  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })
  const isMentor =
    meQuery.data?.role === "mentor" ||
    meQuery.data?.mentor_status === "probation" ||
    meQuery.data?.mentor_status === "active"

  const dashboardQuery = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => apiFetch<DashboardResponse>("/me/dashboard"),
    enabled: Boolean(meQuery.data),
  })

  const profileQuery = useQuery({
    queryKey: ["profile"],
    queryFn: () => apiFetch<ProfileResponse>("/me/profile"),
    enabled: Boolean(meQuery.data),
  })

  const mentorReviewsQuery = useQuery({
    queryKey: ["mentor-reviews"],
    queryFn: () => apiFetch<{ reviews: readonly MentorReviewSummary[] }>("/me/mentor/reviews"),
    enabled: isMentor,
  })

  const mentorSpotChecksQuery = useQuery({
    queryKey: ["mentor-spot-checks"],
    queryFn: () => apiFetch<{ spot_checks: readonly MentorSpotCheck[] }>("/me/mentor/spot-checks"),
    enabled: isMentor,
  })

  const learnerReviewsQuery = useQuery({
    queryKey: ["learner-reviews"],
    queryFn: () => apiFetch<{ reviews: readonly LearnerReview[] }>("/me/learner/reviews"),
    enabled: meQuery.data?.role === "learner" && !isMentor,
  })

  const guardianTeensQuery = useQuery({
    queryKey: ["guardian-teens"],
    queryFn: () => apiFetch<{ teens: readonly GuardianTeenSummary[] }>("/guardian/teens"),
    enabled: meQuery.data?.role === "guardian",
  })
  const [guardianTeenId, setGuardianTeenId] = useState<string | null>(null)

  useEffect(() => {
    if (!guardianTeenId) {
      const first = guardianTeensQuery.data?.teens[0]
      if (first) setGuardianTeenId(first.id)
    }
  }, [guardianTeenId, guardianTeensQuery.data])

  const guardianTeenReviewsQuery = useQuery({
    queryKey: ["guardian-teen-reviews", guardianTeenId],
    queryFn: () =>
      apiFetch<{ reviews: readonly LearnerReview[] }>(
        `/guardian/teens/${encodeURIComponent(guardianTeenId!)}/reviews`,
      ),
    enabled: meQuery.data?.role === "guardian" && Boolean(guardianTeenId),
  })

  useEffect(() => {
    if (meQuery.isError) {
      void navigate({ to: "/signin", search: { redirect: undefined } })
    }
  }, [meQuery.isError, navigate])

  if (meQuery.isLoading) {
    return (
      <main className="min-h-screen bg-off-white p-8">
        <div className="mx-auto max-w-5xl space-y-4">
          <Skeleton className="h-8 w-52" />
          <div className="grid gap-4 sm:grid-cols-3">
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
            <Skeleton className="h-28" />
          </div>
          <Skeleton className="h-48" />
        </div>
      </main>
    )
  }

  if (!meQuery.data) {
    return null
  }

  const user = meQuery.data
  const dash = dashboardQuery.data
  const profile = profileQuery.data
  const isTeen = user.account_kind === "teen"
  const isFree = user.plan === "free"

  return (
    <AppShell user={user}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink">
              Welcome back, {user.display_name}
            </h1>
            <p className="mt-1 text-sm text-muted">
              Track your prompting skill, understanding, and weekly checks.
            </p>
          </div>
          {dash?.this_week.prompt_score !== null && dash?.this_week.prompt_score !== undefined ? (
            <Badge variant="score">This week: {dash.this_week.prompt_score}/10</Badge>
          ) : (
            <Badge variant="neutral">Plan: {user.plan}</Badge>
          )}
        </div>

        {/* Plan, Credits, and This Week summary */}
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardHeader>
              <CardDescription>Plan</CardDescription>
              <CardTitle className="capitalize">{user.plan}</CardTitle>
            </CardHeader>
            <CardContent>
              {isTeen ? (
                <p className="text-xs text-muted">Your guardian manages payments.</p>
              ) : isFree ? (
                <p className="text-xs text-muted">
                  Free includes teach mode and your own model keys.{" "}
                  <Link to="/billing" search={{ status: undefined, tx_ref: undefined }} className="font-medium text-ink underline underline-offset-4">
                    Upgrade or add credits
                  </Link>
                </p>
              ) : (
                <p className="text-xs text-muted">
                  {profile?.fair_use_remaining ?? FAIR_USE_GRADED_SESSIONS_PER_MONTH} graded sessions left this month.
                </p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardDescription>Credits</CardDescription>
              <CardTitle>{user.credits}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted">
                {CREDIT_COSTS.sessionGrade} credit per session. {CREDIT_COSTS.assessment} credits per weekly check.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardDescription>Prompt score (this week)</CardDescription>
              <CardTitle>
                {dash?.this_week.prompt_score !== null && dash?.this_week.prompt_score !== undefined
                  ? `${dash.this_week.prompt_score}/10`
                  : "No data"}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted">
                {dash?.this_week.graded_sessions ?? 0} graded session{dash?.this_week.graded_sessions === 1 ? "" : "s"} this week.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardDescription>Understanding (this week)</CardDescription>
              <CardTitle>
                {dash?.this_week.understanding_score !== null && dash?.this_week.understanding_score !== undefined
                  ? `${dash.this_week.understanding_score}/10`
                  : "No data"}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted">Tracked separately from prompt score.</p>
            </CardContent>
          </Card>
        </div>

        {/* Free user honest prompt (adults only; teens see guardian notice) */}
        {isFree && user.credits === 0 && !isTeen ? (
          <Card>
            <CardHeader>
              <CardTitle>Unlock session grading and weekly checks</CardTitle>
              <CardDescription>
                Your Free plan already includes Pendix with your own keys and teach mode. To grade sessions and get
                weekly checks, buy a pack of {CREDIT_PACKS.pack_3.credits} credits for{" "}
                {formatMoney(CREDIT_PACKS.pack_3.priceCents)} or start {PLANS.solo.name} at{" "}
                {formatMoney(PLANS.solo.prices.monthly)}/month.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Link
                to="/billing"
                search={{ status: undefined, tx_ref: undefined }}
                className="inline-flex h-10 items-center justify-center rounded-pendix bg-ink px-4 text-sm font-semibold text-white hover:opacity-95"
              >
                See credits and plans
              </Link>
            </CardContent>
          </Card>
        ) : null}

        {/* Assessment due + Mentor card row */}
        {dash?.assessment_due || profile?.has_mentor || dash?.mentor || (dash?.mentees.length ?? 0) > 0 ? (
          <div className="grid gap-4 md:grid-cols-2">
            {dash?.assessment_due ? (
              <Card>
                <CardHeader>
                  <CardDescription>Weekly check due</CardDescription>
                  <CardTitle>Your weekly check is ready</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-3">
                  <p className="text-sm text-muted">
                    Due by {formatShortDate(dash.assessment_due.due_at)}. Five short questions from your own code.
                  </p>
                  <div>
                    <Link
                      to="/assessments/$assessmentId"
                      params={{ assessmentId: dash.assessment_due.id }}
                      className="inline-flex h-10 items-center justify-center rounded-pendix bg-hot-orange px-4 text-sm font-semibold text-ink hover:opacity-95"
                    >
                      Open weekly check
                    </Link>
                  </div>
                </CardContent>
              </Card>
            ) : null}

            {dash?.mentor ? (
              <Card>
                <CardHeader>
                  <CardDescription>Human mentor</CardDescription>
                  <CardTitle>{dash.mentor.display_name}</CardTitle>
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  {dash.mentor.bio ? <p className="text-sm text-ink">{dash.mentor.bio}</p> : null}
                  {dash.mentor.stacks.length > 0 ? (
                    <p className="text-sm text-muted">
                      Stacks: {dash.mentor.stacks.map(mentorStackLabel).join(", ")}
                    </p>
                  ) : null}
                  <p className="text-sm text-muted">
                    Rating: {dash.mentor.rating === null ? "Not rated yet" : `${dash.mentor.rating.toFixed(1)} out of 5`}
                  </p>
                  <p className="text-sm text-muted">
                    Time zone: {dash.mentor.tz}. Matched on {formatShortDate(dash.mentor.matched_at)}.
                  </p>
                  <RematchButton />
                </CardContent>
              </Card>
            ) : null}

            {(dash?.mentees ?? []).map((mentee) => (
              <MenteeCard key={mentee.learner_user_id} mentee={mentee} />
            ))}
          </div>
        ) : null}

        {(mentorSpotChecksQuery.data?.spot_checks.filter((spotCheck) => spotCheck.status === "assigned").length ?? 0) >
        0 ? (
          <Card>
            <CardHeader>
              <CardTitle>Blind spot checks</CardTitle>
              <CardDescription>
                A sample of another mentor's corrections is ready for your independent scores.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Link to="/mentor/spot-checks" className="text-sm font-medium text-ink underline underline-offset-4">
                Review assigned spot checks
              </Link>
            </CardContent>
          </Card>
        ) : null}

        {(mentorReviewsQuery.data?.reviews.length ?? 0) > 0 ? (
          <Card>
            <CardHeader>
              <CardTitle>Weekly learner reviews</CardTitle>
              <CardDescription>Review the learner's week by Sunday. Missed reviews are recorded.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {mentorReviewsQuery.data!.reviews.map((review) => (
                <div
                  key={review.id}
                  className="flex flex-wrap items-center justify-between gap-3 rounded-pendix border border-line bg-off-white p-3"
                >
                  <div>
                    <p className="text-sm font-medium text-ink">{review.learner_name}</p>
                    <p className="text-xs text-muted">
                      Week of {review.week_key} · {review.prompt_count} prompts · due {formatShortDate(review.due_at)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={review.status === "submitted" ? "score" : "neutral"}>{review.status}</Badge>
                    <Link
                      to="/mentor/reviews/$reviewId"
                      params={{ reviewId: review.id }}
                      className="text-sm font-medium text-ink underline underline-offset-4"
                    >
                      {review.status === "pending" ? "Start review" : "View review"}
                    </Link>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        ) : null}

        {user.role === "learner" && !isMentor ? (
          <LearnerReviewCards
            reviews={learnerReviewsQuery.data?.reviews ?? []}
            allowRating
            title="Mentor feedback"
            description="Your weekly review feedback and recorded notes. Rate each review once."
          />
        ) : null}

        {user.role === "guardian" && (guardianTeensQuery.data?.teens.length ?? 0) > 0 ? (
          <div className="flex flex-col gap-3">
            <div className="max-w-sm">
              <Select
                label="Teen"
                value={guardianTeenId ?? ""}
                onValueChange={setGuardianTeenId}
                options={guardianTeensQuery.data!.teens.map((teen) => ({
                  value: teen.id,
                  label: teen.display_name,
                }))}
              />
            </div>
            <LearnerReviewCards
              reviews={guardianTeenReviewsQuery.data?.reviews ?? []}
              allowRating={false}
              title="Recorded feedback for your teen"
              description="Weekly review feedback and recorded audio or video your teen can play."
            />
          </div>
        ) : null}

        {/* 8-week trend */}
        <Card>
          <CardHeader>
            <CardTitle>8-week trend</CardTitle>
            <CardDescription>Weekly average prompt score and understanding score (out of 10).</CardDescription>
          </CardHeader>
          <CardContent>
            {dashboardQuery.isLoading ? (
              <Skeleton className="h-36 w-full" />
            ) : (
              <div className="grid grid-cols-4 gap-3 sm:grid-cols-8">
                {(dash?.trend ?? []).map((week) => {
                  const pHeight = week.prompt_score !== null ? Math.max(8, Math.round((week.prompt_score / 10) * 80)) : 4
                  const uHeight =
                    week.understanding_score !== null ? Math.max(8, Math.round((week.understanding_score / 10) * 80)) : 4
                  return (
                    <div key={week.week_start} className="flex flex-col items-center gap-1.5">
                      <div className="flex h-24 items-end gap-1.5" aria-label={`Week of ${week.week_start}`}>
                        <div
                          title={`Prompt score: ${week.prompt_score ?? "none"}`}
                          style={{ height: `${pHeight}px` }}
                          className={`w-3 rounded-t ${week.prompt_score !== null ? "bg-ink" : "bg-line"}`}
                        />
                        <div
                          title={`Understanding: ${week.understanding_score ?? "none"}`}
                          style={{ height: `${uHeight}px` }}
                          className={`w-3 rounded-t ${week.understanding_score !== null ? "bg-muted" : "bg-line/70"}`}
                        />
                      </div>
                      <span className="text-[11px] text-muted">{week.week_start.slice(5)}</span>
                    </div>
                  )
                })}
              </div>
            )}
            <div className="mt-4 flex flex-wrap gap-4 text-xs text-muted">
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm bg-ink" />
                Prompt score
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm bg-muted" />
                Understanding score
              </span>
            </div>
          </CardContent>
        </Card>

        {/* Last 5 sessions */}
        <Card>
          <CardHeader className="flex flex-row items-center justify-between gap-3">
            <div>
              <CardTitle>Recent sessions</CardTitle>
              <CardDescription>Your last 5 coding sessions.</CardDescription>
            </div>
            <Link to="/sessions" className="text-sm font-medium text-ink underline underline-offset-4">
              View all
            </Link>
          </CardHeader>
          <CardContent>
            {dashboardQuery.isLoading ? (
              <div className="space-y-2">
                <Skeleton className="h-12 w-full" />
                <Skeleton className="h-12 w-full" />
              </div>
            ) : !dash?.recent_sessions.length ? (
              <EmptyState
                title="No sessions yet"
                description="Run pendix in your terminal to record and grade your coding sessions."
              />
            ) : (
              <ul className="divide-y divide-line">
                {dash.recent_sessions.map((session) => (
                  <li key={session.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                    <div className="flex flex-col gap-0.5">
                      <Link
                        to="/sessions/$sessionId"
                        params={{ sessionId: session.id }}
                        className="text-sm font-medium text-ink hover:underline underline-offset-4"
                      >
                        {session.project_title || "Untitled session"}
                      </Link>
                      <span className="text-xs text-muted">
                        {formatShortDate(session.created_at)} · <code className="text-xs">{session.model || "unknown model"}</code>
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      {sessionSourceLabel(session.source) ? (
                        <Badge variant="neutral">{sessionSourceLabel(session.source)}</Badge>
                      ) : null}
                      {session.score !== null ? <Badge variant="score">Prompt {session.score}/10</Badge> : null}
                      {session.understanding_score !== null ? (
                        <Badge variant="neutral">Understanding {session.understanding_score}/10</Badge>
                      ) : null}
                      <Badge variant="neutral">{session.status}</Badge>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}

function RematchButton() {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const rematch = useMutation({
    mutationFn: () => apiFetch("/me/mentor/rematch", { method: "POST" }),
    onSuccess: async () => {
      showToast({ title: "New mentor requested", description: "We are matching you again." })
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] })
    },
    onError: (error) => {
      showToast({
        title: "Could not request a new mentor",
        description: error instanceof ApiClientError ? error.message : "Try again later.",
      })
    },
  })

  return (
    <Button variant="secondary" size="sm" onClick={() => rematch.mutate()} disabled={rematch.isPending}>
      {rematch.isPending ? "Requesting..." : "Request a new mentor"}
    </Button>
  )
}

function MenteeCard({
  mentee,
}: {
  readonly mentee: {
    readonly learner_user_id: string
    readonly display_name: string
    readonly tz?: string
    readonly matched_at: string
  }
}) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [reason, setReason] = useState("")
  const [endorsement, setEndorsement] = useState("")
  const endorse = useMutation({
    mutationFn: () =>
      apiFetch("/me/mentor/endorsements", {
        method: "POST",
        body: JSON.stringify({
          learner_user_id: mentee.learner_user_id,
          body: endorsement.trim(),
        }),
      }),
    onSuccess: () => {
      setEndorsement("")
      showToast({
        title: "Endorsement sent",
        description: "The learner must approve it before it appears on their public record.",
      })
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Try again in a moment."
      showToast({ title: "Could not send endorsement", description: message })
    },
  })
  const release = useMutation({
    mutationFn: () =>
      apiFetch("/me/mentor/release", {
        method: "POST",
        body: JSON.stringify({ learner_user_id: mentee.learner_user_id, reason: reason.trim() }),
      }),
    onSuccess: async () => {
      setReason("")
      showToast({ title: "Learner released", description: "They are back in the matching queue." })
      await queryClient.invalidateQueries({ queryKey: ["dashboard"] })
    },
    onError: () => {
      showToast({ title: "Could not release learner", description: "Add a short reason and try again." })
    },
  })

  return (
    <Card>
      <CardHeader>
        <CardDescription>Your learner</CardDescription>
        <CardTitle>{mentee.display_name}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-sm text-muted">
          Matched on {formatShortDate(mentee.matched_at)}
          {mentee.tz ? ` · ${mentee.tz}` : ""}.
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            endorse.mutate()
          }}
          className="flex flex-col gap-2"
        >
          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
            Endorsement
            <textarea
              value={endorsement}
              onChange={(event) => setEndorsement(event.target.value)}
              rows={3}
              maxLength={1000}
              className="w-full rounded-pendix border border-line bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
              placeholder="What did this learner do well? They must approve it before it appears publicly."
            />
          </label>
          <Button
            type="submit"
            variant="secondary"
            size="sm"
            disabled={endorse.isPending || endorsement.trim().length < 10}
          >
            {endorse.isPending ? "Sending..." : "Send endorsement"}
          </Button>
        </form>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            release.mutate()
          }}
          className="flex flex-col gap-2"
        >
          <Input
            label="Release reason"
            required
            minLength={3}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            placeholder="Why are you releasing this learner?"
          />
          <Button type="submit" variant="secondary" size="sm" disabled={release.isPending || reason.trim().length < 3}>
            {release.isPending ? "Releasing..." : "Release learner"}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
