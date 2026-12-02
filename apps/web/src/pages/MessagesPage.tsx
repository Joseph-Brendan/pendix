import { MESSAGE_MAX_CHARS } from "@pendix/shared/communication"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { AppShell } from "../components/AppShell.js"
import {
  ApiClientError,
  apiFetch,
  type GuardianTeenSummary,
  type MeResponse,
  type MessageThreadDetail,
  type MessageThreadSummary,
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

function when(value: string): string {
  return new Date(value).toLocaleString()
}

export function MessagesPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [selectedThreadId, setSelectedThreadId] = useState<string | null>(null)
  const [selectedTeenId, setSelectedTeenId] = useState<string | null>(null)
  const [draft, setDraft] = useState("")
  const [warning, setWarning] = useState<string | null>(null)
  const [reportReason, setReportReason] = useState("")
  const [reportOpen, setReportOpen] = useState(false)

  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })
  const role = meQuery.data?.role
  const isGuardian = role === "guardian" || meQuery.data?.is_guardian === true
  const isMentor =
    role === "mentor" ||
    meQuery.data?.mentor_status === "probation" ||
    meQuery.data?.mentor_status === "active"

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

  const threadsQuery = useQuery({
    queryKey: isGuardian ? ["guardian-message-threads", selectedTeenId] : ["message-threads"],
    queryFn: () =>
      isGuardian && selectedTeenId
        ? apiFetch<{ threads: readonly MessageThreadSummary[] }>(
            `/guardian/teens/${encodeURIComponent(selectedTeenId)}/threads`,
          )
        : apiFetch<{ threads: readonly MessageThreadSummary[] }>("/me/messages/threads"),
    enabled: Boolean(meQuery.data) && (!isGuardian || Boolean(selectedTeenId)),
  })

  useEffect(() => {
    if (!selectedThreadId && threadsQuery.data?.threads[0]) {
      setSelectedThreadId(threadsQuery.data.threads[0].id)
    }
  }, [selectedThreadId, threadsQuery.data])

  const threadQuery = useQuery({
    queryKey: isGuardian
      ? ["guardian-message-thread", selectedTeenId, selectedThreadId]
      : ["message-thread", selectedThreadId],
    queryFn: () =>
      isGuardian && selectedTeenId && selectedThreadId
        ? apiFetch<MessageThreadDetail>(
            `/guardian/teens/${encodeURIComponent(selectedTeenId)}/threads/${encodeURIComponent(selectedThreadId)}/messages`,
          )
        : apiFetch<MessageThreadDetail>(`/me/messages/threads/${encodeURIComponent(selectedThreadId!)}`),
    enabled: Boolean(selectedThreadId) && (!isGuardian || Boolean(selectedTeenId)),
  })

  useEffect(() => {
    if (!isGuardian && threadQuery.data) {
      void queryClient.invalidateQueries({ queryKey: ["message-threads"] })
    }
  }, [isGuardian, queryClient, threadQuery.dataUpdatedAt])

  const sendMutation = useMutation({
    mutationFn: async (input: { readonly threadId: string; readonly body: string }) =>
      apiFetch<{ message: { id: string }; warning: string | null }>(
        `/me/messages/threads/${encodeURIComponent(input.threadId)}`,
        { method: "POST", body: JSON.stringify({ body: input.body }) },
      ),
    onSuccess: async (result) => {
      setDraft("")
      setWarning(result.warning)
      await queryClient.invalidateQueries({ queryKey: ["message-thread", selectedThreadId] })
      await queryClient.invalidateQueries({ queryKey: ["message-threads"] })
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not send the message."
      setWarning(message)
    },
  })

  const reportMutation = useMutation({
    mutationFn: async (input: { readonly threadId: string; readonly reason: string }) =>
      apiFetch(`/messages/threads/${encodeURIComponent(input.threadId)}/report`, {
        method: "POST",
        body: JSON.stringify({ reason: input.reason }),
      }),
    onSuccess: async () => {
      setReportReason("")
      setReportOpen(false)
      showToast({
        title: "Report sent",
        description: "An admin will review this as a high priority report.",
      })
      await queryClient.invalidateQueries({ queryKey: ["message-threads"] })
    },
    onError: () => {
      showToast({ title: "Could not send report", description: "Try again in a moment." })
    },
  })

  useEffect(() => {
    if (meQuery.isError) {
      void navigate({ to: "/signin", search: { redirect: "/messages" } })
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

  const threads = threadsQuery.data?.threads ?? []
  const selectedThread = threads.find((thread) => thread.id === selectedThreadId) ?? null
  const messages = threadQuery.data?.messages ?? []
  const teenOptions =
    guardianTeensQuery.data?.teens.map((teen) => ({ value: teen.id, label: teen.display_name })) ?? []

  return (
    <AppShell user={meQuery.data}>
      <div className="flex flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Messages</h1>
          <p className="mt-1 text-sm text-muted">
            {isGuardian
              ? "You can read your teen's messages but cannot send them."
              : `One private thread with your mentor or learner. Text only, up to ${MESSAGE_MAX_CHARS.toLocaleString()} characters.`}
          </p>
        </div>

        {isGuardian ? (
          teenOptions.length > 0 ? (
            <div className="max-w-sm">
              <Select
                label="Teen"
                value={selectedTeenId ?? ""}
                onValueChange={(value) => {
                  setSelectedTeenId(value)
                  setSelectedThreadId(null)
                  setDraft("")
                  setWarning(null)
                  setReportOpen(false)
                  setReportReason("")
                }}
                options={teenOptions}
              />
            </div>
          ) : (
            <EmptyState title="No linked teens" description="Approved guardian links appear here." />
          )
        ) : null}

        <div className="grid gap-4 lg:grid-cols-[20rem_1fr]">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Threads</CardTitle>
              <CardDescription>Unread messages show a badge.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {threads.length === 0 ? (
                <p className="text-sm text-muted">No message thread yet. A thread appears after a mentor match.</p>
              ) : (
                threads.map((thread) => (
                  <button
                    key={thread.id}
                    type="button"
                    onClick={() => {
                      setSelectedThreadId(thread.id)
                      setDraft("")
                      setWarning(null)
                      setReportOpen(false)
                      setReportReason("")
                    }}
                    className={[
                      "rounded-pendix border p-3 text-left transition-colors",
                      thread.id === selectedThreadId
                        ? "border-line bg-off-white"
                        : "border-line bg-white hover:bg-off-white",
                    ].join(" ")}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium text-ink">{thread.other_user.display_name}</span>
                      <div className="flex items-center gap-1">
                        {thread.teen ? <Badge variant="teach">teen</Badge> : null}
                        {thread.unread_count > 0 ? (
                          <Badge variant="score">{thread.unread_count}</Badge>
                        ) : null}
                      </div>
                    </div>
                    <p className="mt-1 truncate text-xs text-muted">
                      {thread.last_message?.body ?? "No messages yet"}
                    </p>
                  </button>
                ))
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <CardTitle className="text-base">
                    {selectedThread?.other_user.display_name ?? "Select a thread"}
                  </CardTitle>
                  <CardDescription>
                    {selectedThread
                      ? `${selectedThread.other_user.role} · ${selectedThread.other_user.tz}`
                      : "Choose a thread to read messages."}
                  </CardDescription>
                </div>
                {selectedThread && !isMentor ? (
                  <Button variant="secondary" size="sm" onClick={() => setReportOpen((open) => !open)}>
                    Report mentor
                  </Button>
                ) : null}
              </div>
            </CardHeader>
            <CardContent className="flex flex-col gap-4">
              {reportOpen && selectedThread ? (
                <div className="rounded-pendix border border-line bg-orange-tint p-3">
                  <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
                    What happened?
                    <textarea
                      value={reportReason}
                      onChange={(event) => setReportReason(event.target.value)}
                      rows={3}
                      maxLength={2000}
                      className="w-full rounded-pendix border border-line bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
                      placeholder="Explain the problem for the admin team."
                    />
                  </label>
                  <div className="mt-2">
                    <Button
                      variant="accent"
                      size="sm"
                      onClick={() =>
                        reportMutation.mutate({ threadId: selectedThread.id, reason: reportReason })
                      }
                      disabled={reportMutation.isPending || reportReason.trim().length < 10}
                    >
                      {reportMutation.isPending ? "Sending..." : "Send report"}
                    </Button>
                  </div>
                </div>
              ) : null}

              <div className="flex max-h-[28rem] flex-col gap-3 overflow-y-auto">
                {messages.length === 0 ? (
                  <p className="text-sm text-muted">No messages yet.</p>
                ) : (
                  messages.map((message) => (
                    <div
                      key={message.id}
                      className={[
                        "max-w-[85%] rounded-pendix border p-3 text-sm",
                        message.mine
                          ? "self-end border-orange-tint bg-orange-tint text-ink"
                          : "self-start border-line bg-off-white text-ink",
                      ].join(" ")}
                    >
                      <p className="whitespace-pre-wrap">{message.body}</p>
                      <p className="mt-1 text-[11px] text-muted">{when(message.created_at)}</p>
                    </div>
                  ))
                )}
              </div>

              {warning ? (
                <p className="rounded-pendix border border-line bg-off-white p-3 text-sm text-ink">{warning}</p>
              ) : null}

              {isGuardian ? (
                <p className="rounded-pendix border border-line bg-off-white p-3 text-sm text-muted">
                  Guardian view is read only. You can report a mentor from this thread.
                </p>
              ) : selectedThread ? (
                <div className="flex flex-col gap-2">
                  <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
                    Message
                    <textarea
                      value={draft}
                      onChange={(event) => setDraft(event.target.value)}
                      rows={4}
                      maxLength={MESSAGE_MAX_CHARS}
                      className="w-full rounded-pendix border border-line bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
                      placeholder="Write a message."
                    />
                  </label>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted">
                      {draft.length} / {MESSAGE_MAX_CHARS}
                    </span>
                    <Button
                      variant="accent"
                      onClick={() =>
                        sendMutation.mutate({ threadId: selectedThread.id, body: draft.trim() })
                      }
                      disabled={sendMutation.isPending || draft.trim().length === 0}
                    >
                      {sendMutation.isPending ? "Sending..." : "Send"}
                    </Button>
                  </div>
                </div>
              ) : null}
            </CardContent>
          </Card>
        </div>
      </div>
    </AppShell>
  )
}
