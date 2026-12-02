import { CREDIT_PACKS, PLANS, type BillingPeriod, type PaidPlanId } from "@pendix/shared/plans"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { useState } from "react"
import { AppShell } from "../components/AppShell.js"
import { AuthShell } from "../components/AuthShell.js"
import {
  ApiClientError,
  apiFetch,
  formatMoney,
  type GuardianDashboardResponse,
  type GuardianDashboardTeen,
  type MeResponse,
} from "../lib/api.js"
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

function shortDate(value: string | null): string {
  return value ? value.slice(0, 10) : "Not set"
}

function formatWhen(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "Not set"
}

function GuardianLogin() {
  const { showToast } = useToast()
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [linkSent, setLinkSent] = useState(false)
  const passwordSignIn = useMutation({
    mutationFn: () =>
      apiFetch("/auth/signin", {
        method: "POST",
        body: JSON.stringify({ email, password }),
      }),
    onSuccess: () => {
      window.location.assign("/guardian")
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not sign in."
      showToast({ title: "Could not sign in", description: message })
    },
  })
  const emailLink = useMutation({
    mutationFn: () =>
      apiFetch("/guardian/login-link", {
        method: "POST",
        body: JSON.stringify({ email }),
      }),
    onSuccess: () => setLinkSent(true),
    onError: () => showToast({ title: "Could not send the link", description: "Try again in a moment." }),
  })

  return (
    <AuthShell>
      <Card>
        <CardHeader>
          <h1 className="text-xl font-semibold tracking-tight text-ink">Guardian sign in</h1>
          <CardDescription>
            Sign in with your password or ask for an email sign-in link. You can only see teens linked to your
            guardian account.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault()
              passwordSignIn.mutate()
            }}
          >
            <Input
              label="Email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
            <Input
              label="Password"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
            <Button type="submit" variant="accent" disabled={passwordSignIn.isPending}>
              {passwordSignIn.isPending ? "Signing in..." : "Sign in with password"}
            </Button>
          </form>

          <div className="border-t border-line pt-4">
            <p className="text-sm text-muted">No password yet? Use an email sign-in link.</p>
            <form
              className="mt-3 flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault()
                emailLink.mutate()
              }}
            >
              <Input
                label="Email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
              <Button type="submit" variant="secondary" disabled={emailLink.isPending || !email}>
                {emailLink.isPending ? "Sending..." : "Email me a sign-in link"}
              </Button>
              {linkSent ? (
                <p className="text-sm text-ink">Check your email. The link expires in 1 hour.</p>
              ) : null}
            </form>
          </div>
        </CardContent>
      </Card>
    </AuthShell>
  )
}

function TeenCard({ teen }: { readonly teen: GuardianDashboardTeen }) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [plan, setPlan] = useState<PaidPlanId>("solo")
  const [period, setPeriod] = useState<BillingPeriod>("monthly")
  const [refundReason, setRefundReason] = useState("")
  const [confirmClose, setConfirmClose] = useState(false)

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["guardian-dashboard"] })
    await queryClient.invalidateQueries({ queryKey: ["me"] })
  }

  const control = useMutation({
    mutationFn: (input: { readonly action: "pause" | "resume"; readonly confirmed?: boolean }) =>
      apiFetch(`/guardian/teens/${encodeURIComponent(teen.id)}/${input.action}`, { method: "POST" }),
    onSuccess: async (_data, input) => {
      showToast({
        title: input.action === "pause" ? "Mentoring paused" : "Mentoring resumed",
        description:
          input.action === "pause"
            ? "Coding still works. Messages and mentoring jobs are paused."
            : "Messages and mentoring jobs can run again.",
      })
      await refresh()
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not update the account."
      showToast({ title: "Could not update account", description: message })
    },
  })

  const close = useMutation({
    mutationFn: (action: "close" | "withdraw-consent") =>
      apiFetch(`/guardian/teens/${encodeURIComponent(teen.id)}/${action}`, {
        method: "POST",
        body: JSON.stringify({ confirm: true }),
      }),
    onSuccess: async (_data, action) => {
      showToast({
        title: action === "close" ? "Teen account closed" : "Consent withdrawn",
        description: "The teen account and its data were deleted.",
      })
      setConfirmClose(false)
      await refresh()
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not close the account."
      showToast({ title: "Could not close account", description: message })
    },
  })

  const checkout = useMutation({
    mutationFn: (input:
      | { readonly kind: "credits"; readonly pack: "pack_3" | "pack_10" }
      | { readonly kind: "subscription"; readonly plan: PaidPlanId; readonly period: BillingPeriod }) => {
      if (input.kind === "credits") {
        return apiFetch<{ link: string }>("/billing/credits/checkout", {
          method: "POST",
          body: JSON.stringify({ pack: input.pack === "pack_3" ? "3" : "10", teen_user_id: teen.id }),
        })
      }
      return apiFetch<{ link: string }>("/billing/subscribe", {
        method: "POST",
        body: JSON.stringify({ plan: input.plan, period: input.period, teen_user_id: teen.id }),
      })
    },
    onSuccess: (data) => {
      window.location.assign(data.link)
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not start checkout."
      showToast({ title: "Could not start checkout", description: message })
    },
  })

  const cancel = useMutation({
    mutationFn: () =>
      apiFetch(`/guardian/teens/${encodeURIComponent(teen.id)}/billing/cancel`, { method: "POST" }),
    onSuccess: async () => {
      showToast({ title: "Subscription cancelled", description: "Access remains until the period ends." })
      await refresh()
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not cancel."
      showToast({ title: "Could not cancel subscription", description: message })
    },
  })

  const refund = useMutation({
    mutationFn: () =>
      apiFetch(`/guardian/teens/${encodeURIComponent(teen.id)}/billing/refund-request`, {
        method: "POST",
        body: JSON.stringify({ reason: refundReason.trim() }),
      }),
    onSuccess: () => {
      setRefundReason("")
      showToast({ title: "Refund requested", description: "An admin will review the request." })
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not request a refund."
      showToast({ title: "Could not request refund", description: message })
    },
  })

  const approveRecord = useMutation({
    mutationFn: () =>
      apiFetch(`/guardian/teens/${encodeURIComponent(teen.id)}/skill-record/approve`, { method: "POST" }),
    onSuccess: async () => {
      showToast({ title: "Public record approved", description: "The public link can now be opened." })
      await refresh()
    },
    onError: () => showToast({ title: "Could not approve record", description: "Try again in a moment." }),
  })

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>{teen.display_name}</CardTitle>
            <CardDescription>
              {teen.email} · {teen.tz} · guardian since {shortDate(teen.guardian_since)}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="neutral">{teen.plan}</Badge>
            {teen.paused ? <Badge variant="teach">paused</Badge> : null}
            <Badge variant={teen.status === "active" ? "score" : "neutral"}>{teen.status}</Badge>
          </div>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="grid gap-3 sm:grid-cols-3">
          <div className="rounded-pendix border border-line bg-off-white p-3">
            <p className="text-xs text-muted">Graded sessions</p>
            <p className="text-xl font-semibold text-ink">{teen.activity.total_graded}</p>
          </div>
          <div className="rounded-pendix border border-line bg-off-white p-3">
            <p className="text-xs text-muted">Unread messages</p>
            <p className="text-xl font-semibold text-ink">{teen.messages.unread_count}</p>
          </div>
          <div className="rounded-pendix border border-line bg-off-white p-3">
            <p className="text-xs text-muted">Credits</p>
            <p className="text-xl font-semibold text-ink">{teen.billing.credits}</p>
          </div>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-ink">Recent activity</h3>
          <div className="mt-2 flex flex-col gap-2">
            {teen.activity.recent_sessions.length === 0 ? (
              <p className="text-sm text-muted">No graded sessions yet.</p>
            ) : (
              teen.activity.recent_sessions.map((session) => (
                <div
                  key={session.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-pendix border border-line bg-off-white p-3"
                >
                  <div>
                    <p className="text-sm font-medium text-ink">{session.project_title}</p>
                    <p className="text-xs text-muted">{shortDate(session.graded_at ?? session.created_at)}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    {session.score === null ? null : <Badge variant="score">{session.score}/10</Badge>}
                    {session.understanding_score === null ? null : (
                      <span className="text-xs text-muted">understanding {session.understanding_score}/10</span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-ink">Messages</h3>
            <Link to="/messages" className="text-sm font-medium text-ink underline underline-offset-4">
              Read messages
            </Link>
          </div>
          <p className="mt-1 text-xs text-muted">
            {teen.messages.thread_count} thread{teen.messages.thread_count === 1 ? "" : "s"} · read only
          </p>
          {teen.messages.recent_threads.map((thread) => (
            <p key={thread.id} className="mt-2 rounded-pendix border border-line bg-off-white p-2 text-xs text-muted">
              <span className="font-medium text-ink">{thread.mentor_name}:</span>{" "}
              {thread.last_message?.body ?? "No messages yet"}
            </p>
          ))}
        </div>

        <div>
          <h3 className="text-sm font-semibold text-ink">Recorded feedback</h3>
          {teen.recorded_feedback.length === 0 ? (
            <p className="mt-1 text-sm text-muted">No recorded feedback yet.</p>
          ) : (
            <div className="mt-2 flex flex-col gap-3">
              {teen.recorded_feedback.map((review) => (
                <div key={review.review_id} className="rounded-pendix border border-line bg-off-white p-3">
                  <p className="text-sm font-medium text-ink">
                    Week of {review.week_key} · {review.mentor_name}
                  </p>
                  <p className="mt-1 text-sm text-ink">{review.feedback}</p>
                  <div className="mt-2 flex flex-col gap-2">
                    {review.files.map((file) =>
                      file.content_type.startsWith("video/") ? (
                        <video key={file.id} controls src={file.playback_url} className="w-full rounded-pendix" />
                      ) : (
                        <audio key={file.id} controls src={file.playback_url} className="w-full" />
                      ),
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div>
          <h3 className="text-sm font-semibold text-ink">Pending approvals</h3>
          <div className="mt-2 flex flex-col gap-2">
            {teen.pending_approvals.skill_record ? (
              <div className="rounded-pendix border border-line bg-orange-tint p-3">
                <p className="text-sm text-ink">Public skill record waiting for your approval.</p>
                <p className="mt-1 text-xs text-muted">
                  It shows the teen's display name only. It is hidden until you approve.
                </p>
                <div className="mt-2">
                  <Button
                    variant="accent"
                    size="sm"
                    onClick={() => approveRecord.mutate()}
                    disabled={approveRecord.isPending}
                  >
                    {approveRecord.isPending ? "Approving..." : "Approve public record"}
                  </Button>
                </div>
              </div>
            ) : null}
            {teen.pending_approvals.call_requests.length === 0 ? (
              <p className="text-sm text-muted">No pending call requests.</p>
            ) : (
              teen.pending_approvals.call_requests.map((call) => (
                <p key={call.id} className="rounded-pendix border border-line bg-off-white p-3 text-sm text-ink">
                  Call with {call.mentor_name} on {formatWhen(call.scheduled_for)}. Waiting for the mentor to
                  confirm.
                </p>
              ))
            )}
          </div>
        </div>

        <div>
          <h3 className="text-sm font-semibold text-ink">Billing</h3>
          <p className="mt-1 text-sm text-muted">
            Plan: {teen.billing.plan} · credits: {teen.billing.credits}
            {teen.billing.subscription
              ? ` · ${teen.billing.subscription.plan} ${teen.billing.subscription.period} until ${shortDate(
                  teen.billing.subscription.current_period_end,
                )}`
              : ""}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => checkout.mutate({ kind: "credits", pack: "pack_3" })}
              disabled={checkout.isPending}
            >
              Buy 3 credits ({formatMoney(CREDIT_PACKS.pack_3.priceCents)})
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => checkout.mutate({ kind: "credits", pack: "pack_10" })}
              disabled={checkout.isPending}
            >
              Buy 10 credits ({formatMoney(CREDIT_PACKS.pack_10.priceCents)})
            </Button>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <Select
              label="Plan"
              value={plan}
              onValueChange={(value) => setPlan(value as PaidPlanId)}
              options={[
                { value: "solo", label: PLANS.solo.name },
                { value: "mentored", label: PLANS.mentored.name },
              ]}
            />
            <Select
              label="Period"
              value={period}
              onValueChange={(value) => setPeriod(value as BillingPeriod)}
              options={[
                { value: "monthly", label: "Monthly" },
                { value: "two_month", label: "Two months" },
                { value: "yearly", label: "Yearly" },
              ]}
            />
            <div className="flex items-end">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => checkout.mutate({ kind: "subscription", plan, period })}
                disabled={checkout.isPending}
              >
                Subscribe
              </Button>
            </div>
          </div>
          {teen.billing.subscription ? (
            <div className="mt-3">
              <Button variant="secondary" size="sm" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
                {cancel.isPending ? "Cancelling..." : "Cancel subscription"}
              </Button>
            </div>
          ) : null}
          <div className="mt-3 flex flex-col gap-2">
            <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
              Refund request
              <textarea
                value={refundReason}
                onChange={(event) => setRefundReason(event.target.value)}
                rows={2}
                maxLength={500}
                className="w-full rounded-pendix border border-line bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
                placeholder="Tell the admin why this payment should be refunded."
              />
            </label>
            <div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => refund.mutate()}
                disabled={refund.isPending || refundReason.trim().length < 5}
              >
                {refund.isPending ? "Requesting..." : "Request refund"}
              </Button>
            </div>
          </div>
        </div>

        <div className="border-t border-line pt-4">
          <div className="flex flex-wrap gap-2">
            {teen.paused ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => control.mutate({ action: "resume" })}
                disabled={control.isPending}
              >
                Resume mentoring and messages
              </Button>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => control.mutate({ action: "pause" })}
                disabled={control.isPending}
              >
                Pause mentoring and messages
              </Button>
            )}
            <Button variant="secondary" size="sm" onClick={() => setConfirmClose((open) => !open)}>
              Close account
            </Button>
          </div>
          {confirmClose ? (
            <div className="mt-3 rounded-pendix border border-ink bg-off-white p-3">
              <p className="text-sm font-medium text-ink">This deletes all of the teen's Pendix data.</p>
              <p className="mt-1 text-xs text-muted">This cannot be undone. Coding and mentoring both stop.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  variant="accent"
                  size="sm"
                  onClick={() => close.mutate("close")}
                  disabled={close.isPending}
                >
                  Confirm close
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => close.mutate("withdraw-consent")}
                  disabled={close.isPending}
                >
                  Withdraw consent and close
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setConfirmClose(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  )
}

export function GuardianDashboardPage() {
  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })
  const dashboardQuery = useQuery({
    queryKey: ["guardian-dashboard"],
    queryFn: () => apiFetch<GuardianDashboardResponse>("/guardian/dashboard"),
    enabled: Boolean(meQuery.data?.is_guardian || meQuery.data?.role === "guardian"),
  })

  if (meQuery.isLoading) {
    return (
      <AuthShell>
        <Skeleton className="h-64 w-full" />
      </AuthShell>
    )
  }
  if (meQuery.isError || !meQuery.data) {
    return <GuardianLogin />
  }
  if (!meQuery.data.is_guardian && meQuery.data.role !== "guardian") {
    return (
      <AuthShell>
        <Card>
          <CardHeader>
            <h1 className="text-xl font-semibold tracking-tight text-ink">Guardian access required</h1>
            <CardDescription>This page is for approved guardians.</CardDescription>
          </CardHeader>
          <CardContent>
            <Link to="/" className="text-sm font-medium text-ink underline underline-offset-4">
              Back to your dashboard
            </Link>
          </CardContent>
        </Card>
      </AuthShell>
    )
  }

  return (
    <AppShell user={meQuery.data}>
      <div className="flex flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Guardian</h1>
          <p className="mt-1 text-sm text-muted">
            Your linked teens, their progress, recorded feedback, approvals and billing.
          </p>
        </div>
        {dashboardQuery.isLoading ? <Skeleton className="h-64 w-full" /> : null}
        {dashboardQuery.data?.teens.length === 0 ? (
          <EmptyState
            title="No linked teens"
            description="Approved guardian links appear here after a teen approves your email."
          />
        ) : null}
        <div className="flex flex-col gap-5">
          {(dashboardQuery.data?.teens ?? []).map((teen) => (
            <TeenCard key={teen.id} teen={teen} />
          ))}
        </div>
      </div>
    </AppShell>
  )
}
