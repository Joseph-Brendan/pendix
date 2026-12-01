import { RUBRIC, RUBRIC_CRITERIA, type PromptScores } from "@pendix/shared/rubric"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useEffect, useState } from "react"
import { AppShell } from "../components/AppShell.js"
import { apiFetch, type MeResponse, type MentorSpotCheck } from "../lib/api.js"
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

function percent(value: number): string {
  return `${Math.round(value * 100)}%`
}

function scoreOptions() {
  return [
    { value: "0", label: "0" },
    { value: "1", label: "1" },
    { value: "2", label: "2" },
  ]
}

export function MentorSpotChecksPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [drafts, setDrafts] = useState<Readonly<Record<string, PromptScores>>>({})
  const [feedback, setFeedback] = useState<Readonly<Record<string, string>>>({})
  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })
  const spotChecksQuery = useQuery({
    queryKey: ["mentor-spot-checks"],
    queryFn: () => apiFetch<{ spot_checks: readonly MentorSpotCheck[] }>("/me/mentor/spot-checks"),
    enabled: Boolean(meQuery.data),
  })

  const submitMutation = useMutation({
    mutationFn: (input: { readonly id: string; readonly scores: PromptScores; readonly feedback: string }) =>
      apiFetch(`/me/mentor/spot-checks/${encodeURIComponent(input.id)}`, {
        method: "POST",
        body: JSON.stringify({ scores: input.scores, feedback: input.feedback || undefined }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["mentor-spot-checks"] })
      showToast({
        title: "Spot check submitted",
        description: "Your scores are compared with the first mentor and count toward quality.",
      })
    },
    onError: () => {
      showToast({ title: "Could not submit spot check", description: "Try again in a moment." })
    },
  })

  useEffect(() => {
    if (meQuery.isError) {
      void navigate({ to: "/signin", search: { redirect: "/mentor/spot-checks" } })
    }
  }, [meQuery.isError, navigate])

  if (meQuery.isLoading || spotChecksQuery.isLoading) {
    return (
      <main className="min-h-screen bg-off-white p-8">
        <Skeleton className="mx-auto h-64 max-w-5xl" />
      </main>
    )
  }
  if (!meQuery.data) return null

  const spotChecks = spotChecksQuery.data?.spot_checks ?? []
  const assigned = spotChecks.filter((spotCheck) => spotCheck.status === "assigned")

  return (
    <AppShell user={meQuery.data}>
      <div className="flex flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Blind spot checks</h1>
          <p className="mt-1 text-sm text-muted">
            The first mentor's scores are hidden. Score the prompt yourself. Your agreement feeds mentor quality.
          </p>
        </div>

        {assigned.length === 0 && spotChecks.length === 0 ? (
          <EmptyState title="No spot checks" description="Spot checks appear here when a sample of another mentor's review is assigned to you." />
        ) : null}

        {spotChecks.map((spotCheck) => {
          const draft = drafts[spotCheck.id] ?? spotCheck.my_scores ?? spotCheck.scores
          const note = feedback[spotCheck.id] ?? ""
          return (
            <Card key={spotCheck.id}>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">
                      {spotCheck.learner_name}: prompt {spotCheck.prompt_index + 1}
                    </CardTitle>
                    <CardDescription>{spotCheck.project_title}</CardDescription>
                  </div>
                  <Badge variant={spotCheck.status === "submitted" ? "score" : "neutral"}>{spotCheck.status}</Badge>
                </div>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <p className="rounded-pendix border border-line bg-off-white p-3 text-sm text-ink">
                  {spotCheck.prompt_text}
                </p>

                <div className="rounded-pendix border border-line bg-off-white p-3 text-xs text-muted">
                  {RUBRIC_CRITERIA.map((criterion) => (
                    <p key={criterion}>
                      <span className="font-medium text-ink">{RUBRIC[criterion].label}:</span>{" "}
                      {spotCheck.reasons[criterion]}
                    </p>
                  ))}
                  <p className="mt-1">
                    AI total {spotCheck.total}/10, confidence {Math.round(spotCheck.confidence * 100)}%.
                  </p>
                </div>

                <div className="grid gap-3 sm:grid-cols-5">
                  {RUBRIC_CRITERIA.map((criterion) => (
                    <Select
                      key={criterion}
                      label={RUBRIC[criterion].label}
                      value={String(draft[criterion])}
                      onValueChange={(value) =>
                        setDrafts((current) => {
                          const base = current[spotCheck.id] ?? spotCheck.my_scores ?? spotCheck.scores
                          return {
                            ...current,
                            [spotCheck.id]: { ...base, [criterion]: Number(value) },
                          }
                        })
                      }
                      options={scoreOptions()}
                      disabled={spotCheck.status === "submitted"}
                    />
                  ))}
                </div>

                {spotCheck.status === "submitted" ? (
                  <div className="rounded-pendix border border-line bg-orange-tint p-3 text-sm text-ink">
                    Agreement with the first mentor: {spotCheck.agreement === null ? "pending" : percent(spotCheck.agreement)}
                  </div>
                ) : (
                  <>
                    <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
                      Note for the quality record (optional)
                      <textarea
                        value={note}
                        onChange={(event) => setFeedback((current) => ({ ...current, [spotCheck.id]: event.target.value }))}
                        rows={3}
                        maxLength={2000}
                        className="w-full rounded-pendix border border-line bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
                      />
                    </label>
                    <div>
                      <Button
                        variant="accent"
                        onClick={() => submitMutation.mutate({ id: spotCheck.id, scores: draft, feedback: note })}
                        disabled={submitMutation.isPending}
                      >
                        {submitMutation.isPending ? "Submitting..." : "Submit spot check"}
                      </Button>
                    </div>
                  </>
                )}
              </CardContent>
            </Card>
          )
        })}
      </div>
    </AppShell>
  )
}
