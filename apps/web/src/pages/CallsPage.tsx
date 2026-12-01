import { CALL_DURATION_MINUTES } from "@pendix/shared/communication"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { AppShell } from "../components/AppShell.js"
import {
  ApiClientError,
  apiFetch,
  type CallSummary,
  type GuardianTeenSummary,
  type MeResponse,
  type MentorAvailabilitySlot,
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
  Select,
  Skeleton,
  useToast,
} from "../ui/index.js"

function when(value: string | null): string {
  return value ? new Date(value).toLocaleString() : "Time not set"
}

function CallRow({
  call,
  isMentor,
  onUpdated,
}: {
  readonly call: CallSummary
  readonly isMentor: boolean
  readonly onUpdated: () => Promise<void>
}) {
  const { showToast } = useToast()
  const [meetingLink, setMeetingLink] = useState(call.meeting_link ?? "")
  const [guardianConfirmed, setGuardianConfirmed] = useState(call.guardian_confirmed_at !== null)
  const updateMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/me/calls/${encodeURIComponent(call.id)}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...(meetingLink.trim() ? { meeting_link: meetingLink.trim() } : {}),
          ...(call.guardian_attending ? { guardian_confirmed: guardianConfirmed } : {}),
        }),
      }),
    onSuccess: async () => {
      showToast({ title: "Call updated", description: "The meeting link is saved." })
      await onUpdated()
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not update the call."
      showToast({ title: "Could not update call", description: message })
    },
  })

  return (
    <div className="rounded-pendix border border-line bg-off-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-ink">
            {call.other_display_name ?? "Pendix call"} · {when(call.scheduled_for)}
          </p>
          <p className="text-xs text-muted">
            {CALL_DURATION_MINUTES} minutes · {call.status}
            {call.guardian_attending ? " · guardian attending" : ""}
          </p>
        </div>
        <Badge variant={call.status === "scheduled" ? "score" : "neutral"}>{call.status}</Badge>
      </div>

      {call.meeting_link && !isMentor ? (
        <a
          href={call.meeting_link}
          target="_blank"
          rel="noreferrer"
          className="mt-2 inline-block text-sm font-medium text-ink underline underline-offset-4"
        >
          Open meeting link
        </a>
      ) : null}

      {isMentor && call.status !== "cancelled" && call.status !== "completed" ? (
        <div className="mt-3 flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-sm font-medium text-ink">
            Meeting link
            <input
              value={meetingLink}
              onChange={(event) => setMeetingLink(event.target.value)}
              placeholder="https://meet.example.com/session"
              className="h-10 rounded-pendix border border-line bg-white px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
            />
          </label>
          {call.guardian_attending ? (
            <label className="flex items-center gap-2 text-sm text-ink">
              <input
                type="checkbox"
                checked={guardianConfirmed}
                onChange={(event) => setGuardianConfirmed(event.target.checked)}
                className="h-4 w-4 rounded border-line text-hot-orange focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
              />
              I confirm the guardian will attend
            </label>
          ) : null}
          <div>
            <Button
              variant="accent"
              size="sm"
              onClick={() => updateMutation.mutate()}
              disabled={
                updateMutation.isPending ||
                meetingLink.trim().length === 0 ||
                (call.guardian_attending && !guardianConfirmed)
              }
            >
              {updateMutation.isPending ? "Saving..." : "Confirm call"}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

export function CallsPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [selectedTeenId, setSelectedTeenId] = useState<string | null>(null)
  const [startsAt, setStartsAt] = useState("")

  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })
  const role = meQuery.data?.role
  const isGuardian = role === "guardian"
  const isMentor =
    role === "mentor" ||
    meQuery.data?.mentor_status === "probation" ||
    meQuery.data?.mentor_status === "active"
  const isTeen = meQuery.data?.account_kind === "teen"

  const guardianTeensQuery = useQuery({
    queryKey: ["guardian-teens"],
    queryFn: () => apiFetch<{ teens: readonly GuardianTeenSummary[] }>("/guardian/teens"),
    enabled: isGuardian,
  })

  useEffect(() => {
    if (isGuardian && !selectedTeenId) {
      const first = guardianTeensQuery.data?.teens[0]
      if (first) setSelectedTeenId(first.id)
    }
  }, [guardianTeensQuery.data, isGuardian, selectedTeenId])

  const callsQuery = useQuery({
    queryKey: isGuardian ? ["guardian-calls", selectedTeenId] : ["calls"],
    queryFn: () =>
      isGuardian && selectedTeenId
        ? apiFetch<{ calls: readonly CallSummary[]; availability: readonly MentorAvailabilitySlot[] }>(
            `/guardian/teens/${encodeURIComponent(selectedTeenId)}/calls`,
          )
        : apiFetch<{
            calls: readonly CallSummary[]
            availability: readonly MentorAvailabilitySlot[]
            can_book: boolean
          }>("/me/calls"),
    enabled: Boolean(meQuery.data) && (!isGuardian || Boolean(selectedTeenId)),
  })

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: ["calls"] })
    if (selectedTeenId) {
      await queryClient.invalidateQueries({ queryKey: ["guardian-calls", selectedTeenId] })
    }
  }

  const availabilityMutation = useMutation({
    mutationFn: () =>
      apiFetch("/me/mentor/availability", {
        method: "POST",
        body: JSON.stringify({ starts_at: new Date(startsAt).toISOString() }),
      }),
    onSuccess: async () => {
      setStartsAt("")
      showToast({ title: "Availability added", description: "Learners can now book this slot." })
      await refresh()
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not add availability."
      showToast({ title: "Could not add slot", description: message })
    },
  })

  const deleteMutation = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/me/mentor/availability/${encodeURIComponent(id)}`, { method: "DELETE" }),
    onSuccess: refresh,
  })

  const bookMutation = useMutation({
    mutationFn: (input: { readonly availabilityId: string; readonly guardian: boolean }) =>
      apiFetch(
        input.guardian && selectedTeenId
          ? `/guardian/teens/${encodeURIComponent(selectedTeenId)}/calls`
          : "/me/calls",
        {
          method: "POST",
          body: JSON.stringify({ availability_id: input.availabilityId }),
        },
      ),
    onSuccess: async () => {
      showToast({
        title: "Call requested",
        description: "Your mentor will add a meeting link and confirm the time.",
      })
      await refresh()
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not book the call."
      showToast({ title: "Could not book call", description: message })
    },
  })

  useEffect(() => {
    if (meQuery.isError) {
      void navigate({ to: "/signin", search: { redirect: "/calls" } })
    }
  }, [meQuery.isError, navigate])

  if (meQuery.isLoading) {
    return (
      <main className="min-h-screen bg-off-white p-8">
        <Skeleton className="mx-auto h-64 max-w-5xl" />
      </main>
    )
  }
  if (!meQuery.data) return null

  const availability = callsQuery.data?.availability ?? []
  const calls = callsQuery.data?.calls ?? []
  const canBook = !isMentor && !isGuardian && !isTeen
  const teenOptions =
    guardianTeensQuery.data?.teens.map((teen) => ({ value: teen.id, label: teen.display_name })) ?? []

  return (
    <AppShell user={meQuery.data}>
      <div className="flex flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Calls</h1>
          <p className="mt-1 text-sm text-muted">
            One {CALL_DURATION_MINUTES} minute call each month for adult learners. Teens cannot book calls.
          </p>
        </div>

        {isTeen ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Calls are not available for teen accounts</CardTitle>
              <CardDescription>
                Your guardian can request a call that they attend. Your mentor must confirm your guardian will be
                present.
              </CardDescription>
            </CardHeader>
          </Card>
        ) : null}

        {isGuardian ? (
          teenOptions.length > 0 ? (
            <div className="max-w-sm">
              <Select
                label="Teen"
                value={selectedTeenId ?? ""}
                onValueChange={setSelectedTeenId}
                options={teenOptions}
              />
            </div>
          ) : (
            <EmptyState title="No linked teens" description="Approved guardian links appear here." />
          )
        ) : null}

        {isMentor ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Your availability</CardTitle>
              <CardDescription>
                Add {CALL_DURATION_MINUTES} minute slots. Learners can book one call each month.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
                  Slot start
                  <input
                    type="datetime-local"
                    value={startsAt}
                    onChange={(event) => setStartsAt(event.target.value)}
                    className="h-10 rounded-pendix border border-line bg-white px-3 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
                  />
                </label>
                <Button
                  variant="accent"
                  onClick={() => availabilityMutation.mutate()}
                  disabled={availabilityMutation.isPending || startsAt.length === 0}
                >
                  {availabilityMutation.isPending ? "Adding..." : "Add slot"}
                </Button>
              </div>
              <div className="flex flex-col gap-2">
                {availability.length === 0 ? (
                  <p className="text-sm text-muted">No open slots.</p>
                ) : (
                  availability.map((slot) => (
                    <div
                      key={slot.id}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-pendix border border-line bg-off-white p-3"
                    >
                      <span className="text-sm text-ink">{when(slot.starts_at)}</span>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => deleteMutation.mutate(slot.id)}
                        disabled={deleteMutation.isPending}
                      >
                        Remove
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </CardContent>
          </Card>
        ) : null}

        {!isMentor && !isTeen && !isGuardian ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Available slots</CardTitle>
              <CardDescription>Book one {CALL_DURATION_MINUTES} minute call each month.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {availability.length === 0 ? (
                <p className="text-sm text-muted">Your mentor has no open slots.</p>
              ) : (
                availability.map((slot) => (
                  <div
                    key={slot.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-pendix border border-line bg-off-white p-3"
                  >
                    <span className="text-sm text-ink">{when(slot.starts_at)}</span>
                    <Button
                      variant="accent"
                      size="sm"
                      onClick={() => bookMutation.mutate({ availabilityId: slot.id, guardian: false })}
                      disabled={bookMutation.isPending || !canBook}
                    >
                      Book call
                    </Button>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        ) : null}

        {isGuardian && selectedTeenId ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Request a call you attend</CardTitle>
              <CardDescription>
                Your teen cannot book a call. Your mentor must confirm you will be present.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {availability.length === 0 ? (
                <p className="text-sm text-muted">The mentor has no open slots.</p>
              ) : (
                availability.map((slot) => (
                  <div
                    key={slot.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-pendix border border-line bg-off-white p-3"
                  >
                    <span className="text-sm text-ink">{when(slot.starts_at)}</span>
                    <Button
                      variant="accent"
                      size="sm"
                      onClick={() => bookMutation.mutate({ availabilityId: slot.id, guardian: true })}
                      disabled={bookMutation.isPending}
                    >
                      Request call
                    </Button>
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        ) : null}

        <Card>
          <CardHeader>
            <CardTitle className="text-base">Your calls</CardTitle>
            <CardDescription>Meeting links appear after your mentor confirms.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {calls.length === 0 ? (
              <p className="text-sm text-muted">No calls yet.</p>
            ) : (
              calls.map((call) => (
                <CallRow key={call.id} call={call} isMentor={isMentor} onUpdated={refresh} />
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}
