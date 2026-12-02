import { MENTOR_STATUSES } from "@pendix/shared/mentors"
import { RUBRIC_CRITERIA } from "@pendix/shared/rubric"
import type { PromptScores } from "@pendix/shared/rubric"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useEffect, useState, type FormEvent, type ReactNode } from "react"
import { AppShell } from "../components/AppShell.js"
import {
  API_URL,
  ApiClientError,
  apiFetch,
  formatMoney,
  type AdminFlagsResponse,
  type AdminMentorDetail,
  type AdminMentorListItem,
  type AdminPayoutRun,
  type AdminUserSummary,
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
  Input,
  Select,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  useToast,
} from "../ui/index.js"

const STATUS_LABELS: Readonly<Record<string, string>> = {
  applied: "Applied",
  test_passed: "Test passed",
  test_failed: "Test failed",
  interview_scheduled: "Interview scheduled",
  interview_passed: "Interview passed",
  rejected: "Rejected",
  probation: "Probation",
  active: "Active",
  suspended: "Suspended",
  removed: "Removed",
}

function scoreText(scores: PromptScores | null): string {
  if (!scores) return "No answer"
  return RUBRIC_CRITERIA.map((criterion) => `${criterion[0]!.toUpperCase()}:${scores[criterion]}`).join(" ")
}

function shortDate(value: string | null): string {
  return value ? value.slice(0, 10) : "Not set"
}

export function AdminPage() {
  const navigate = useNavigate()
  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })

  useEffect(() => {
    if (meQuery.isError) {
      void navigate({ to: "/signin", search: { redirect: "/admin" } })
    }
  }, [meQuery.isError, navigate])

  if (meQuery.isLoading) {
    return (
      <main className="min-h-screen bg-off-white p-8">
        <Skeleton className="mx-auto h-64 max-w-6xl" />
      </main>
    )
  }
  if (!meQuery.data) return null

  if (meQuery.data.role !== "admin") {
    return (
      <AppShell user={meQuery.data}>
        <Card>
          <CardHeader>
            <CardTitle>Admin only</CardTitle>
            <CardDescription>This console is only for accounts with the admin role.</CardDescription>
          </CardHeader>
        </Card>
      </AppShell>
    )
  }

  return (
    <AppShell user={meQuery.data}>
      <div className="flex flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Admin</h1>
          <p className="mt-1 text-sm text-muted">Mentor pipeline, flags and user support.</p>
        </div>
        <Tabs
          defaultValue="mentors"
          items={[
            { value: "mentors", label: "Mentors", content: <MentorPipelinePanel /> },
            { value: "payouts", label: "Payouts", content: <PayoutsPanel /> },
            { value: "flags", label: "Flags", content: <FlagsPanel /> },
            { value: "users", label: "Users", content: <UsersPanel /> },
          ]}
        />
      </div>
    </AppShell>
  )
}

function MentorPipelinePanel() {
  const [status, setStatus] = useState("all")
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const listQuery = useQuery({
    queryKey: ["admin-mentor-applications", status],
    queryFn: () => {
      const query = status === "all" ? "" : `?status=${encodeURIComponent(status)}`
      return apiFetch<{ applications: readonly AdminMentorListItem[] }>(`/admin/mentor-applications${query}`)
    },
  })

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader>
          <CardTitle>Mentor pipeline</CardTitle>
          <CardDescription>Filter applicants by status and open an applicant to run the next step.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="max-w-xs">
            <Select
              label="Status"
              value={status}
              onValueChange={setStatus}
              options={[
                { value: "all", label: "All statuses" },
                ...MENTOR_STATUSES.map((item) => ({ value: item, label: STATUS_LABELS[item] ?? item })),
              ]}
            />
          </div>
          {listQuery.isLoading ? <Skeleton className="h-48 w-full" /> : null}
          {!listQuery.isLoading && (listQuery.data?.applications.length ?? 0) === 0 ? (
            <p className="text-sm text-muted">No mentor applications in this status.</p>
          ) : null}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Applicant</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Teen badge</TableHead>
                <TableHead>Interview</TableHead>
                <TableHead>Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(listQuery.data?.applications ?? []).map((application) => (
                <TableRow key={application.id}>
                  <TableCell>
                    <div className="font-medium">{application.display_name}</div>
                    <div className="text-xs text-muted">{application.email}</div>
                  </TableCell>
                  <TableCell>
                    <Badge variant={application.status === "active" ? "score" : "neutral"}>
                      {STATUS_LABELS[application.status] ?? application.status}
                    </Badge>
                  </TableCell>
                  <TableCell>{application.teen_badge_granted_at ? "Granted" : "Not granted"}</TableCell>
                  <TableCell className="text-xs text-muted">
                    {shortDate(application.interview_scheduled_at)}
                  </TableCell>
                  <TableCell>
                    <Button variant="secondary" size="sm" onClick={() => setSelectedId(application.id)}>
                      Open
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      {selectedId ? <MentorDetailPanel applicationId={selectedId} onClose={() => setSelectedId(null)} /> : null}
    </div>
  )
}

function MentorDetailPanel({
  applicationId,
  onClose,
}: {
  readonly applicationId: string
  readonly onClose: () => void
}) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const detailQuery = useQuery({
    queryKey: ["admin-mentor-detail", applicationId],
    queryFn: () => apiFetch<AdminMentorDetail>(`/admin/mentor-applications/${applicationId}`),
  })
  const detail = detailQuery.data
  const [interviewDate, setInterviewDate] = useState("")
  const [meetingLink, setMeetingLink] = useState("")
  const [interviewNotes, setInterviewNotes] = useState("")
  const [resultNotes, setResultNotes] = useState("")
  const [referenceCheck, setReferenceCheck] = useState(false)
  const [safeguarding, setSafeguarding] = useState(false)
  const [idVerified, setIdVerified] = useState(false)

  useEffect(() => {
    if (!detail) return
    setInterviewDate(
      detail.application.interview_scheduled_at
        ? detail.application.interview_scheduled_at.slice(0, 16)
        : "",
    )
    setMeetingLink(detail.application.interview_meeting_link ?? "")
    setInterviewNotes(detail.application.interview_notes ?? "")
    setReferenceCheck(detail.application.reference_check_done)
    setSafeguarding(detail.application.safeguarding_training_done)
    setIdVerified(detail.application.id_verified)
  }, [detail])

  async function refresh() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["admin-mentor-detail", applicationId] }),
      queryClient.invalidateQueries({ queryKey: ["admin-mentor-applications"] }),
      queryClient.invalidateQueries({ queryKey: ["admin-flags"] }),
    ])
  }

  const schedule = useMutation({
    mutationFn: () =>
      apiFetch<{ application: unknown }>(`/admin/mentor-applications/${applicationId}/interview`, {
        method: "POST",
        body: JSON.stringify({
          scheduled_at: new Date(interviewDate).toISOString(),
          meeting_link: meetingLink.trim(),
          notes: interviewNotes.trim() || undefined,
        }),
      }),
    onSuccess: async () => {
      showToast({ title: "Interview scheduled", description: "The applicant has been emailed." })
      await refresh()
    },
    onError: (error) => {
      showToast({
        title: "Could not schedule interview",
        description: error instanceof ApiClientError ? error.message : "Check the date and meeting link.",
      })
    },
  })

  const result = useMutation({
    mutationFn: (passed: boolean) =>
      apiFetch<{ application: unknown }>(`/admin/mentor-applications/${applicationId}/interview-result`, {
        method: "POST",
        body: JSON.stringify({ result: passed ? "passed" : "rejected", notes: resultNotes.trim() }),
      }),
    onSuccess: async (_body, passed) => {
      showToast({
        title: passed ? "Interview passed" : "Interview rejected",
        description: passed ? "Mentor moved to probation with 5 seats." : "The applicant has been emailed.",
      })
      await refresh()
    },
    onError: (error) => {
      showToast({
        title: "Could not save interview result",
        description: error instanceof ApiClientError ? error.message : "Write notes and try again.",
      })
    },
  })

  const badge = useMutation({
    mutationFn: () =>
      apiFetch<{ application: unknown }>(`/admin/mentor-applications/${applicationId}/teen-badge`, {
        method: "POST",
        body: JSON.stringify({
          reference_check_done: referenceCheck,
          safeguarding_training_done: safeguarding,
          id_verified: idVerified,
        }),
      }),
    onSuccess: async () => {
      showToast({ title: "Teen badge granted", description: "All three checks are recorded." })
      await refresh()
    },
    onError: (error) => {
      showToast({
        title: "Could not grant teen badge",
        description: error instanceof ApiClientError ? error.message : "Complete all three checks.",
      })
    },
  })

  const changeStatus = useMutation({
    mutationFn: (status: string) =>
      apiFetch<{ application: unknown }>(`/admin/mentor-applications/${applicationId}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      }),
    onSuccess: async (_body, status) => {
      showToast({ title: `Mentor ${status}` })
      await refresh()
    },
  })

  if (detailQuery.isLoading) return <Skeleton className="h-96 w-full" />
  if (!detail) return <p className="text-sm text-ink">Could not load this applicant.</p>

  const allChecks = referenceCheck && safeguarding && idVerified

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>{detail.application.legal_name}</CardTitle>
            <CardDescription>
              {detail.applicant.display_name} · {detail.applicant.email} ·{" "}
              {STATUS_LABELS[detail.application.status] ?? detail.application.status}
            </CardDescription>
          </div>
          <Button variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-8">
        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-pendix border border-line bg-off-white p-4 text-sm">
            <p className="font-medium text-ink">Application</p>
            <p className="mt-2 text-muted">
              {detail.application.country} · {detail.application.timezone} · {detail.application.years_experience} years
            </p>
            <p className="mt-2 text-muted">{detail.application.bio}</p>
            <p className="mt-2 text-muted">Availability: {detail.application.weekly_availability}</p>
            <p className="mt-2 text-muted">Wants teens: {detail.application.wants_teens ? "Yes" : "No"}</p>
            <p className="mt-2 text-muted">Profile: {detail.application.profile_url}</p>
          </div>
          <div className="rounded-pendix border border-line bg-off-white p-4 text-sm">
            <p className="font-medium text-ink">Test</p>
            <p className="mt-2 text-muted">
              {detail.tests.last_score === null
                ? "No completed test yet"
                : `${Math.round(detail.tests.last_score * 100)}% exact agreement`}
            </p>
            <p className="mt-2 text-muted">Attempts used: {detail.tests.attempts_used} of 2</p>
            <p className="mt-2 text-muted">Interview: {shortDate(detail.application.interview_scheduled_at)}</p>
            <p className="mt-2 text-muted">Result: {detail.application.interview_result ?? "Not marked"}</p>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">ID document</h2>
            <p className="text-sm text-muted">Private. Only admins can open this file.</p>
          </div>
          <IdDocumentViewer url={detail.id_document_url} contentType={detail.id_document_content_type} />
        </section>

        <section className="flex flex-col gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Per prompt comparison</h2>
            <p className="text-sm text-muted">Applicant scores next to the human scores.</p>
          </div>
          {detail.test_comparison ? (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Prompt</TableHead>
                  <TableHead>Applicant</TableHead>
                  <TableHead>Human</TableHead>
                  <TableHead>Exact</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {detail.test_comparison.prompts.map((prompt) => (
                  <TableRow key={prompt.prompt_id}>
                    <TableCell className="max-w-md">{prompt.prompt}</TableCell>
                    <TableCell className="font-mono text-xs">{scoreText(prompt.applicant_scores)}</TableCell>
                    <TableCell className="font-mono text-xs">{scoreText(prompt.human_scores)}</TableCell>
                    <TableCell>
                      <Badge variant={prompt.matches === prompt.criteria ? "score" : "neutral"}>
                        {prompt.matches}/{prompt.criteria}
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-muted">No completed test to compare yet.</p>
          )}
        </section>

        <section className="flex flex-col gap-3">
          <h2 className="text-base font-semibold text-ink">Interview</h2>
          <form
            onSubmit={(event) => {
              event.preventDefault()
              schedule.mutate()
            }}
            className="grid gap-3 rounded-pendix border border-line bg-off-white p-4 sm:grid-cols-2"
          >
            <label className="flex flex-col gap-1 text-sm font-medium text-ink">
              Date and time
              <input
                type="datetime-local"
                required
                value={interviewDate}
                onChange={(event) => setInterviewDate(event.target.value)}
                className="h-10 rounded-pendix border border-line bg-white px-3 text-sm text-ink"
              />
            </label>
            <Input
              label="Meeting link"
              type="url"
              required
              value={meetingLink}
              onChange={(event) => setMeetingLink(event.target.value)}
            />
            <label className="flex flex-col gap-1 text-sm font-medium text-ink sm:col-span-2">
              Interview notes
              <textarea
                rows={3}
                value={interviewNotes}
                onChange={(event) => setInterviewNotes(event.target.value)}
                className="rounded-pendix border border-line bg-white px-3 py-2 text-sm text-ink"
              />
            </label>
            <div className="sm:col-span-2">
              <Button type="submit" variant="primary" disabled={schedule.isPending}>
                {schedule.isPending ? "Scheduling..." : "Schedule interview"}
              </Button>
            </div>
          </form>

          <div className="grid gap-3 rounded-pendix border border-line bg-off-white p-4">
            <label className="flex flex-col gap-1 text-sm font-medium text-ink">
              Result notes
              <textarea
                rows={3}
                required
                value={resultNotes}
                onChange={(event) => setResultNotes(event.target.value)}
                className="rounded-pendix border border-line bg-white px-3 py-2 text-sm text-ink"
              />
            </label>
            <div className="flex flex-wrap gap-2">
              <Button
                variant="accent"
                onClick={() => result.mutate(true)}
                disabled={result.isPending || !resultNotes.trim()}
              >
                Mark passed
              </Button>
              <Button
                variant="danger"
                onClick={() => result.mutate(false)}
                disabled={result.isPending || !resultNotes.trim()}
              >
                Mark rejected
              </Button>
            </div>
          </div>
        </section>

        <section className="flex flex-col gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Teen badge</h2>
            <p className="text-sm text-muted">All three checks must be complete before granting.</p>
          </div>
          <div className="flex flex-col gap-2 rounded-pendix border border-line bg-off-white p-4 text-sm text-ink">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={referenceCheck}
                onChange={(event) => setReferenceCheck(event.target.checked)}
                className="h-4 w-4 accent-ink"
              />
              Reference check done
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={safeguarding}
                onChange={(event) => setSafeguarding(event.target.checked)}
                className="h-4 w-4 accent-ink"
              />
              Safeguarding training completed
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={idVerified}
                onChange={(event) => setIdVerified(event.target.checked)}
                className="h-4 w-4 accent-ink"
              />
              ID verified
            </label>
            <div className="mt-2">
              <Button variant="primary" onClick={() => badge.mutate()} disabled={!allChecks || badge.isPending}>
                {badge.isPending ? "Granting..." : "Grant teen badge"}
              </Button>
            </div>
          </div>
        </section>

        <section className="flex flex-wrap items-center gap-2">
          <Button variant="danger" onClick={() => changeStatus.mutate("suspended")} disabled={changeStatus.isPending}>
            Suspend
          </Button>
          <Button variant="danger" onClick={() => changeStatus.mutate("removed")} disabled={changeStatus.isPending}>
            Remove
          </Button>
        </section>
      </CardContent>
    </Card>
  )
}

function IdDocumentViewer({
  url,
  contentType,
}: {
  readonly url: string | null
  readonly contentType: string | null
}) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!url) return
    let created: string | null = null
    let cancelled = false
    void fetch(`${API_URL}${url}`, { credentials: "include" })
      .then((response) => {
        if (!response.ok) throw new Error("Could not load the ID document.")
        return response.blob()
      })
      .then((blob) => {
        if (cancelled) return
        created = URL.createObjectURL(blob)
        setObjectUrl(created)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
      if (created) URL.revokeObjectURL(created)
    }
  }, [url])

  if (!url) return <p className="text-sm text-muted">No ID document uploaded.</p>
  if (failed) return <p className="text-sm text-ink">Could not load the ID document.</p>
  if (!objectUrl) return <Skeleton className="h-40 w-full" />
  if (contentType?.startsWith("image/")) {
    return <img src={objectUrl} alt="Mentor ID document" className="max-h-96 rounded-pendix border border-line" />
  }
  if (contentType === "application/pdf") {
    return <iframe title="Mentor ID document" src={objectUrl} className="h-96 w-full rounded-pendix border border-line" />
  }
  return (
    <a href={objectUrl} target="_blank" rel="noreferrer" className="text-sm font-medium text-ink underline">
      Open ID document
    </a>
  )
}

function PayoutsPanel() {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const runsQuery = useQuery({
    queryKey: ["admin-payout-runs"],
    queryFn: () => apiFetch<{ runs: readonly AdminPayoutRun[] }>("/admin/payout-runs"),
  })
  const approveMutation = useMutation({
    mutationFn: (runId: string) =>
      apiFetch(`/admin/payout-runs/${encodeURIComponent(runId)}/approve`, { method: "POST" }),
    onSuccess: async () => {
      showToast({
        title: "Payout run approved",
        description: "Flutterwave transfers were sent once for each mentor.",
      })
      await queryClient.invalidateQueries({ queryKey: ["admin-payout-runs"] })
      await queryClient.invalidateQueries({ queryKey: ["admin-flags"] })
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not approve the payout run."
      showToast({ title: "Could not approve payout run", description: message })
    },
  })

  if (runsQuery.isLoading) return <Skeleton className="h-64 w-full" />
  if (!runsQuery.data) return <p className="text-sm text-ink">Could not load payout runs.</p>
  if (runsQuery.data.runs.length === 0) {
    return <p className="text-sm text-muted">No payout runs yet.</p>
  }

  return (
    <div className="flex flex-col gap-4">
      {runsQuery.data.runs.map((run) => (
        <Card key={run.id}>
          <CardHeader>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <CardTitle className="text-base">Payout run {run.period_key}</CardTitle>
                <CardDescription>
                  Prepared {shortDate(run.prepared_at)} · approved {shortDate(run.approved_at)}
                </CardDescription>
              </div>
              <Badge variant={run.status === "approved" ? "score" : "neutral"}>{run.status}</Badge>
            </div>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {run.payouts.length === 0 ? (
              <p className="text-sm text-muted">No mentors with a positive payout.</p>
            ) : (
              run.payouts.map((payout) => (
                <div key={payout.id} className="rounded-pendix border border-line bg-off-white p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="text-sm font-medium text-ink">
                        {payout.display_name ?? payout.mentor_user_id} ·{" "}
                        {formatMoney(payout.amount_cents, payout.currency)}
                      </p>
                      <p className="text-xs text-muted">
                        Gross {formatMoney(payout.gross_cents, payout.currency)} · deductions{" "}
                        {formatMoney(payout.deductions_cents, payout.currency)} · rollover{" "}
                        {formatMoney(payout.rollover_cents, payout.currency)}
                      </p>
                      <p className="text-xs text-muted">
                        {payout.bank_name} · {payout.account_name} · {payout.account_number_masked} ·{" "}
                        {payout.bank_country}
                      </p>
                    </div>
                    <Badge variant={payout.status === "paid" ? "score" : "neutral"}>{payout.status}</Badge>
                  </div>
                  {payout.failure_reason ? (
                    <p className="mt-1 text-xs text-ink">Failed: {payout.failure_reason}</p>
                  ) : null}
                </div>
              ))
            )}
            {run.status === "prepared" ? (
              <div>
                <Button
                  variant="accent"
                  onClick={() => approveMutation.mutate(run.id)}
                  disabled={approveMutation.isPending}
                >
                  {approveMutation.isPending ? "Approving..." : "Approve and send"}
                </Button>
              </div>
            ) : null}
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

function FlagsPanel() {
  const flagsQuery = useQuery({
    queryKey: ["admin-flags"],
    queryFn: () => apiFetch<AdminFlagsResponse>("/admin/flags"),
  })

  if (flagsQuery.isLoading) return <Skeleton className="h-64 w-full" />
  if (!flagsQuery.data) return <p className="text-sm text-ink">Could not load flags.</p>

  return (
    <div className="flex flex-col gap-4">
      <FlagCard title="Mentor probation">
        {flagsQuery.data.mentor_probation.length === 0 ? (
          <p className="text-sm text-muted">No mentor probation flags.</p>
        ) : (
          flagsQuery.data.mentor_probation.map((flag) => (
            <p key={flag.id} className="text-sm text-ink">
              {flag.display_name ?? flag.mentor_id}: rating {flag.rating ?? "none"}, spot-check{" "}
              {flag.spot_check_agreement === null ? "none" : `${Math.round(flag.spot_check_agreement * 100)}%`}
            </p>
          ))
        )}
      </FlagCard>
      <FlagCard title="Flagged messages">
        {flagsQuery.data.messages.length === 0 ? (
          <p className="text-sm text-muted">No flagged messages.</p>
        ) : (
          flagsQuery.data.messages.map((flag) => (
            <div key={flag.id} className="text-sm text-ink">
              <p>
                <span className="font-medium">{flag.kind}</span> · {flag.priority} priority ·{" "}
                {shortDate(flag.created_at)}
              </p>
              {flag.message_body ? <p className="text-muted">{flag.message_body}</p> : null}
              <p className="text-xs text-muted">{flag.reason}</p>
            </div>
          ))
        )}
      </FlagCard>
      <FlagCard title="Late mentor replies">
        {flagsQuery.data.late_replies.length === 0 ? (
          <p className="text-sm text-muted">No late reply flags.</p>
        ) : (
          flagsQuery.data.late_replies.map((flag) => (
            <p key={flag.id} className="text-sm text-ink">
              {flag.target_id} ·{" "}
              {typeof flag.details.late_count === "number" ? flag.details.late_count : "?"} late ·{" "}
              {shortDate(flag.created_at)}
            </p>
          ))
        )}
      </FlagCard>
      <FlagCard title="Blocked teen marketing">
        {flagsQuery.data.marketing_blocked.length === 0 ? (
          <p className="text-sm text-muted">No marketing emails blocked.</p>
        ) : (
          flagsQuery.data.marketing_blocked.map((flag) => (
            <p key={flag.id} className="text-sm text-ink">
              User {flag.target_id} · {flag.reason} · {shortDate(flag.created_at)}
            </p>
          ))
        )}
      </FlagCard>
      <FlagCard title="Guardian refund requests">
        {flagsQuery.data.refund_requests.length === 0 ? (
          <p className="text-sm text-muted">No guardian refund requests.</p>
        ) : (
          flagsQuery.data.refund_requests.map((flag) => (
            <p key={flag.id} className="text-sm text-ink">
              Payment {flag.payment_id} · {flag.reason} · {shortDate(flag.created_at)}
            </p>
          ))
        )}
      </FlagCard>
      <FlagCard title="Refunds">
        {flagsQuery.data.refunds.length === 0 ? (
          <p className="text-sm text-muted">No refund flags.</p>
        ) : (
          flagsQuery.data.refunds.map((refund) => (
            <p key={refund.id} className="text-sm text-ink">
              {refund.display_name} · {formatMoney(refund.amount_cents, refund.currency)} · {refund.status}
            </p>
          ))
        )}
      </FlagCard>
      <FlagCard title="Failed jobs">
        {flagsQuery.data.failed_jobs.length === 0 ? (
          <p className="text-sm text-muted">No failed jobs.</p>
        ) : (
          flagsQuery.data.failed_jobs.map((job) => (
            <p key={job.id} className="text-sm text-ink">
              {job.kind} · attempts {job.attempts} · {job.last_error ?? "No error text"}
            </p>
          ))
        )}
      </FlagCard>
      <FlagCard title="Payout runs">
        {flagsQuery.data.payout_runs.length === 0 ? (
          <p className="text-sm text-muted">No payout runs.</p>
        ) : (
          flagsQuery.data.payout_runs.map((payout) => (
            <p key={payout.id} className="text-sm text-ink">
              {payout.display_name} · {formatMoney(payout.amount_cents, payout.currency)} · {payout.status}
            </p>
          ))
        )}
      </FlagCard>
    </div>
  )
}

function FlagCard({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">{children}</CardContent>
    </Card>
  )
}

function UsersPanel() {
  const [search, setSearch] = useState("")
  const [submitted, setSubmitted] = useState("")
  const usersQuery = useQuery({
    queryKey: ["admin-users", submitted],
    queryFn: () =>
      apiFetch<{ users: readonly AdminUserSummary[] }>(`/admin/users?email=${encodeURIComponent(submitted)}`),
    enabled: submitted.length >= 3,
  })

  function searchUsers(event: FormEvent) {
    event.preventDefault()
    setSubmitted(search.trim())
  }

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardHeader>
          <CardTitle>Users</CardTitle>
          <CardDescription>Search by email to see plan, credits, groups and guardian links.</CardDescription>
        </CardHeader>
        <CardContent>
          <form onSubmit={searchUsers} className="flex flex-wrap items-end gap-3">
            <div className="min-w-64 flex-1">
              <Input label="Email search" value={search} onChange={(event) => setSearch(event.target.value)} />
            </div>
            <Button type="submit" variant="primary" disabled={search.trim().length < 3}>
              Search
            </Button>
          </form>
        </CardContent>
      </Card>

      {usersQuery.isLoading ? <Skeleton className="h-40 w-full" /> : null}
      {!usersQuery.isLoading && submitted.length >= 3 && (usersQuery.data?.users.length ?? 0) === 0 ? (
        <p className="text-sm text-muted">No users match that email.</p>
      ) : null}

      {(usersQuery.data?.users ?? []).map((user) => (
        <Card key={user.id}>
          <CardHeader>
            <CardTitle className="text-base">{user.display_name}</CardTitle>
            <CardDescription>
              {user.email} · {user.role} · {user.plan} · {user.credits} credits
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4 text-sm">
            <div>
              <p className="font-medium text-ink">Groups</p>
              {user.groups.length === 0 ? (
                <p className="text-muted">No groups.</p>
              ) : (
                user.groups.map((group) => (
                  <p key={group.group_id} className="text-muted">
                    {group.name} · {group.role} · {group.seat_plan ?? "no seat"}
                  </p>
                ))
              )}
            </div>
            <div>
              <p className="font-medium text-ink">Guardian links</p>
              {user.guardian_links.length === 0 ? (
                <p className="text-muted">No guardian links.</p>
              ) : (
                user.guardian_links.map((link) => (
                  <p key={link.id} className="text-muted">
                    {link.email} · {link.approved_at ? `approved ${shortDate(link.approved_at)}` : "pending"}
                  </p>
                ))
              )}
            </div>
            <UserGrantForm user={user} />
          </CardContent>
        </Card>
      ))}
    </div>
  )
}

function UserGrantForm({ user }: { readonly user: AdminUserSummary }) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [amount, setAmount] = useState(1)
  const [note, setNote] = useState("")
  const grant = useMutation({
    mutationFn: () =>
      apiFetch(`/admin/users/${user.id}/credits`, {
        method: "POST",
        body: JSON.stringify({ amount, note: note.trim() }),
      }),
    onSuccess: async () => {
      showToast({ title: "Credits granted", description: `Granted ${amount} credits to ${user.display_name}.` })
      setNote("")
      await queryClient.invalidateQueries({ queryKey: ["admin-users"] })
    },
    onError: (error) => {
      showToast({
        title: "Could not grant credits",
        description: error instanceof ApiClientError ? error.message : "Add a note and try again.",
      })
    },
  })

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        grant.mutate()
      }}
      className="grid gap-3 rounded-pendix border border-line bg-off-white p-4 sm:grid-cols-[140px_1fr_auto] sm:items-end"
    >
      <Input
        label="Credits"
        type="number"
        min={1}
        max={10000}
        value={amount}
        onChange={(event) => setAmount(Math.max(1, Number(event.target.value) || 1))}
      />
      <Input
        label="Note"
        required
        minLength={3}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        placeholder="Why these credits are granted"
      />
      <Button type="submit" variant="primary" disabled={grant.isPending || note.trim().length < 3}>
        {grant.isPending ? "Granting..." : "Grant credits"}
      </Button>
    </form>
  )
}
