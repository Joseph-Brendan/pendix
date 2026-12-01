import {
  SKILL_RECORD_SECTION_LABELS,
  SKILL_RECORD_SECTIONS,
  type SkillRecordSection,
} from "@pendix/shared/skill-record"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { AppShell } from "../components/AppShell.js"
import {
  ApiClientError,
  apiFetch,
  type MeResponse,
  type SkillRecordResponse,
  type SkillRecordSession,
  type SkillRecordWeek,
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
  Skeleton,
  useToast,
} from "../ui/index.js"

function shortDate(value: string | null): string {
  return value ? value.slice(0, 10) : "Not yet"
}

function TrendChart({
  weeks,
  field,
  label,
}: {
  readonly weeks: readonly SkillRecordWeek[]
  readonly field: "prompt_score" | "understanding_score"
  readonly label: string
}) {
  return (
    <div className="flex h-32 items-end gap-1.5" role="img" aria-label={label}>
      {weeks.map((week) => {
        const value = week[field]
        const height = value === null ? 4 : Math.max(8, Math.round((value / 10) * 88))
        return (
          <div key={week.week_start} className="flex flex-1 flex-col items-center gap-1">
            <span className="text-[10px] text-muted">{value === null ? "" : value}</span>
            <div
              title={`${week.week_start}: ${value === null ? "no score" : `${value}/10`}`}
              className={`w-full rounded-t ${value === null ? "bg-line" : "bg-ink"}`}
              style={{ height: `${height}px` }}
            />
            <span className="text-[9px] text-muted">{week.week_start.slice(5)}</span>
          </div>
        )
      })}
    </div>
  )
}

function SessionEvidence({ session }: { readonly session: SkillRecordSession }) {
  return (
    <div className="rounded-pendix border border-line bg-off-white p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-medium text-ink">{session.public_title}</p>
          <p className="text-xs text-muted">
            Week of {session.week_start} · {shortDate(session.graded_at)}
          </p>
        </div>
        <div className="flex items-center gap-1">
          {session.hidden ? <Badge variant="neutral">hidden</Badge> : null}
          {session.average_score === null ? null : <Badge variant="score">{session.average_score}/10</Badge>}
        </div>
      </div>
      <div className="mt-3 flex flex-col gap-3">
        {session.prompts.map((prompt) => (
          <div key={prompt.prompt_index} className="border-l-2 border-orange-tint pl-3">
            <p className="text-sm text-ink">{prompt.text}</p>
            <p className="mt-1 text-xs text-muted">
              Score {prompt.total}/10 · confidence is kept separate
            </p>
            <p className="mt-1 text-xs text-muted">
              <span className="font-medium text-ink">Improved prompt:</span> {prompt.improved_prompt}
            </p>
          </div>
        ))}
      </div>
    </div>
  )
}

export function SkillRecordPage() {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [sections, setSections] = useState<readonly SkillRecordSection[]>([])
  const [titles, setTitles] = useState<Readonly<Record<string, string>>>({})
  const [hidden, setHidden] = useState<Readonly<Record<string, boolean>>>({})

  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })
  const recordQuery = useQuery({
    queryKey: ["skill-record"],
    queryFn: () => apiFetch<SkillRecordResponse>("/me/skill-record"),
    enabled: Boolean(meQuery.data),
  })

  const record = recordQuery.data
  useEffect(() => {
    if (!record) return
    setSections(record.record.visible_sections)
    setTitles(Object.fromEntries(record.sessions.map((session) => [session.session_id, session.public_title])))
    setHidden(Object.fromEntries(record.sessions.map((session) => [session.session_id, session.hidden])))
  }, [record])

  const updateSections = useMutation({
    mutationFn: () =>
      apiFetch<SkillRecordResponse>("/me/skill-record", {
        method: "PATCH",
        body: JSON.stringify({ visible_sections: sections }),
      }),
    onSuccess: async () => {
      showToast({ title: "Sections saved", description: "The public page uses these sections." })
      await queryClient.invalidateQueries({ queryKey: ["skill-record"] })
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not save sections."
      showToast({ title: "Could not save sections", description: message })
    },
  })

  const updateProjects = useMutation({
    mutationFn: () => {
      const overrides: Record<string, { title?: string; hidden?: boolean }> = {}
      for (const session of record?.sessions ?? []) {
        const title = (titles[session.session_id] ?? session.public_title).trim()
        const isHidden = hidden[session.session_id] ?? session.hidden
        if (title !== session.project_title || isHidden) {
          overrides[session.session_id] = {
            ...(title !== session.project_title && title ? { title } : {}),
            ...(isHidden ? { hidden: true } : {}),
          }
        }
      }
      return apiFetch<SkillRecordResponse>("/me/skill-record", {
        method: "PATCH",
        body: JSON.stringify({ project_overrides: overrides }),
      })
    },
    onSuccess: async () => {
      showToast({ title: "Projects saved", description: "Public titles and hidden sessions are updated." })
      await queryClient.invalidateQueries({ queryKey: ["skill-record"] })
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not save projects."
      showToast({ title: "Could not save projects", description: message })
    },
  })

  const publish = useMutation({
    mutationFn: async () => {
      await apiFetch("/me/skill-record", {
        method: "PATCH",
        body: JSON.stringify({ visible_sections: sections }),
      })
      return apiFetch<SkillRecordResponse>("/me/skill-record/publish", { method: "POST" })
    },
    onSuccess: async (data) => {
      showToast({
        title: data.record.pending_guardian_approval ? "Waiting for guardian approval" : "Public link created",
        description: data.record.pending_guardian_approval
          ? "We emailed your guardian. The link works after they approve."
          : "Your link is private until you share it.",
      })
      await queryClient.invalidateQueries({ queryKey: ["skill-record"] })
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not create the link."
      showToast({ title: "Could not create public link", description: message })
    },
  })

  const revoke = useMutation({
    mutationFn: () => apiFetch<SkillRecordResponse>("/me/skill-record/revoke", { method: "POST" }),
    onSuccess: async () => {
      showToast({ title: "Public link revoked", description: "The old link now returns not found." })
      await queryClient.invalidateQueries({ queryKey: ["skill-record"] })
    },
  })

  const approveEndorsement = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/me/skill-record/endorsements/${encodeURIComponent(id)}/approve`, { method: "POST" }),
    onSuccess: async () => {
      showToast({ title: "Endorsement approved", description: "It can now appear on your public record." })
      await queryClient.invalidateQueries({ queryKey: ["skill-record"] })
    },
  })

  async function copyPublicLink() {
    if (!record?.record.public_url) return
    await navigator.clipboard.writeText(record.record.public_url)
    showToast({ title: "Link copied", description: "Paste it into your CV or profile." })
  }

  if (meQuery.isLoading || recordQuery.isLoading) {
    return (
      <main className="min-h-screen bg-off-white p-8">
        <Skeleton className="mx-auto h-64 max-w-5xl" />
      </main>
    )
  }
  if (!meQuery.data) return null
  if (!record) {
    return (
      <AppShell user={meQuery.data}>
        <EmptyState title="Skill record unavailable" description="Sign in as a learner to open this page." />
      </AppShell>
    )
  }

  const pendingEndorsements = record.endorsements.filter((endorsement) => endorsement.approved_at === null)
  const approvedEndorsements = record.endorsements.filter((endorsement) => endorsement.approved_at !== null)

  return (
    <AppShell user={meQuery.data}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink">Skill record</h1>
            <p className="mt-1 text-sm text-muted">
              {record.total_graded_sessions} graded {record.total_graded_sessions === 1 ? "session" : "sessions"}.
              Private by default.
            </p>
          </div>
          <Badge variant={record.record.public_visible ? "score" : "neutral"}>
            {record.record.public_visible ? "public" : record.record.is_public ? "waiting" : "private"}
          </Badge>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Public link</CardTitle>
            <CardDescription>Only the sections you tick appear on the public page.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {record.record.public_url ? (
              <div className="flex flex-wrap items-center gap-2">
                <code className="min-w-0 flex-1 break-all rounded-pendix border border-line bg-off-white px-3 py-2 text-xs text-ink">
                  {record.record.public_url}
                </code>
                <Button variant="secondary" size="sm" onClick={() => void copyPublicLink()}>
                  Copy link
                </Button>
                {record.record.public_visible ? (
                  <a
                    href={record.record.public_url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm font-medium text-ink underline underline-offset-4"
                  >
                    Open
                  </a>
                ) : null}
              </div>
            ) : (
              <p className="text-sm text-muted">Your record is private. Create a link when you are ready.</p>
            )}
            {record.record.pending_guardian_approval ? (
              <p className="rounded-pendix border border-line bg-orange-tint p-3 text-sm text-ink">
                Waiting for your guardian to approve this link. We emailed them. The public page stays hidden until
                they approve.
              </p>
            ) : null}
            {record.record.guardian_required && record.record.guardian_approved_at ? (
              <p className="text-xs text-muted">Approved by your guardian.</p>
            ) : null}
            <div className="flex flex-col gap-2">
              {SKILL_RECORD_SECTIONS.map((section) => (
                <label key={section} className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={sections.includes(section)}
                    onChange={(event) =>
                      setSections((current) =>
                        event.target.checked
                          ? [...current, section]
                          : current.filter((item) => item !== section),
                      )
                    }
                    className="h-4 w-4 rounded border-line text-hot-orange focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
                  />
                  {SKILL_RECORD_SECTION_LABELS[section]}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" onClick={() => updateSections.mutate()} disabled={updateSections.isPending}>
                {updateSections.isPending ? "Saving..." : "Save sections"}
              </Button>
              {record.record.is_public ? (
                <Button variant="secondary" onClick={() => revoke.mutate()} disabled={revoke.isPending}>
                  {revoke.isPending ? "Revoking..." : "Revoke public link"}
                </Button>
              ) : (
                <Button variant="accent" onClick={() => publish.mutate()} disabled={publish.isPending}>
                  {publish.isPending ? "Creating..." : "Create public link"}
                </Button>
              )}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Prompt score by week</CardTitle>
            <CardDescription>Average prompt score across graded sessions in the last 12 weeks.</CardDescription>
          </CardHeader>
          <CardContent>
            <TrendChart weeks={record.weeks} field="prompt_score" label="Prompt score by week" />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Understanding score by week</CardTitle>
            <CardDescription>Average understanding score across graded sessions in the last 12 weeks.</CardDescription>
          </CardHeader>
          <CardContent>
            <TrendChart weeks={record.weeks} field="understanding_score" label="Understanding score by week" />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Assessment results</CardTitle>
            <CardDescription>Weekly checks from your own work.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {record.assessments.length === 0 ? (
              <p className="text-sm text-muted">No graded assessments yet.</p>
            ) : (
              record.assessments.map((assessment) => (
                <div
                  key={assessment.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-pendix border border-line bg-off-white p-3"
                >
                  <span className="text-sm text-ink">Week of {assessment.week_key ?? "not set"}</span>
                  <div className="flex items-center gap-2">
                    <Badge variant="score">{assessment.total_score === null ? "Not graded" : `${assessment.total_score}/10`}</Badge>
                    <span className="text-xs text-muted">{assessment.status}</span>
                  </div>
                </div>
              ))
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Projects</CardTitle>
            <CardDescription>Rename a project for the public page or hide a session completely.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {record.sessions.length === 0 ? (
              <p className="text-sm text-muted">No graded projects yet.</p>
            ) : (
              record.sessions.map((session) => (
                <div key={session.session_id} className="flex flex-col gap-2 rounded-pendix border border-line bg-off-white p-3">
                  <Input
                    label="Public title"
                    value={titles[session.session_id] ?? session.public_title}
                    onChange={(event) =>
                      setTitles((current) => ({ ...current, [session.session_id]: event.target.value }))
                    }
                  />
                  <label className="flex items-center gap-2 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={hidden[session.session_id] ?? session.hidden}
                      onChange={(event) =>
                        setHidden((current) => ({ ...current, [session.session_id]: event.target.checked }))
                      }
                      className="h-4 w-4 rounded border-line text-hot-orange focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
                    />
                    Hide this session from the public record
                  </label>
                </div>
              ))
            )}
            <div>
              <Button variant="secondary" onClick={() => updateProjects.mutate()} disabled={updateProjects.isPending}>
                {updateProjects.isPending ? "Saving..." : "Save project settings"}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Mentor endorsements</CardTitle>
            <CardDescription>Endorsements only appear after you approve them.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {pendingEndorsements.length === 0 && approvedEndorsements.length === 0 ? (
              <p className="text-sm text-muted">No endorsements yet.</p>
            ) : null}
            {pendingEndorsements.map((endorsement) => (
              <div key={endorsement.id} className="rounded-pendix border border-line bg-off-white p-3">
                <p className="text-sm text-ink">{endorsement.body}</p>
                <p className="mt-1 text-xs text-muted">{endorsement.mentor_name}</p>
                <div className="mt-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => approveEndorsement.mutate(endorsement.id)}
                    disabled={approveEndorsement.isPending}
                  >
                    Approve endorsement
                  </Button>
                </div>
              </div>
            ))}
            {approvedEndorsements.map((endorsement) => (
              <div key={endorsement.id} className="rounded-pendix border border-line bg-orange-tint p-3">
                <p className="text-sm text-ink">{endorsement.body}</p>
                <p className="mt-1 text-xs text-muted">{endorsement.mentor_name} · approved</p>
              </div>
            ))}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Evidence</CardTitle>
            <CardDescription>Graded prompts and improved versions. Hidden sessions are marked here and omitted from the public page.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {record.sessions.length === 0 ? (
              <p className="text-sm text-muted">No graded sessions yet.</p>
            ) : (
              record.sessions.map((session) => <SessionEvidence key={session.session_id} session={session} />)
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}
