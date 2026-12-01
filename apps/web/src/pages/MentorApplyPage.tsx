import {
  MENTOR_COUNTRIES,
  MENTOR_ID_CONTENT_TYPES,
  MENTOR_LANGUAGES,
  MENTOR_MAX_ID_BYTES,
  MENTOR_PASS_RATE,
  MENTOR_STACKS,
  MENTOR_TERMS_VERSION,
  type MentorOption,
} from "@pendix/shared/mentors"
import { RUBRIC, RUBRIC_CRITERIA, type PromptScores } from "@pendix/shared/rubric"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "@tanstack/react-router"
import { useEffect, useState, type FormEvent } from "react"
import { AppShell } from "../components/AppShell.js"
import {
  ApiClientError,
  apiFetch,
  type MeResponse,
  type MentorApplicationResponse,
  type MentorTestPrompt,
  type MentorTestResult,
  type MentorTestStartResponse,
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

function baseScores(): PromptScores {
  return { goal: 1, context: 1, constraints: 1, verification: 1, steps: 1 }
}

function scoreOptions() {
  return [
    { value: "0", label: "0" },
    { value: "1", label: "1" },
    { value: "2", label: "2" },
  ]
}

function shortDate(iso: string | null): string {
  return iso ? iso.slice(0, 10) : ""
}

async function readFileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = typeof reader.result === "string" ? reader.result : ""
      resolve(result.includes(",") ? result.slice(result.indexOf(",") + 1) : result)
    }
    reader.onerror = () => reject(new Error("Could not read the ID document."))
    reader.readAsDataURL(file)
  })
}

function loadApplication(): Promise<MentorApplicationResponse | null> {
  return apiFetch<MentorApplicationResponse>("/mentor/application").catch((error) => {
    if (error instanceof ApiClientError && error.status === 404) return null
    throw error
  })
}

export function MentorApplyPage() {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })
  const applicationQuery = useQuery({
    queryKey: ["mentor-application"],
    queryFn: loadApplication,
    enabled: Boolean(meQuery.data && meQuery.data.account_kind === "adult"),
    retry: false,
  })

  useEffect(() => {
    if (meQuery.isError) {
      void navigate({ to: "/signin", search: { redirect: "/mentor/apply" } })
    }
  }, [meQuery.isError, navigate])

  if (meQuery.isLoading) {
    return (
      <main className="min-h-screen bg-off-white p-8">
        <Skeleton className="mx-auto h-52 max-w-4xl" />
      </main>
    )
  }
  if (!meQuery.data) return null

  const user = meQuery.data
  const application = applicationQuery.data

  return (
    <AppShell user={user}>
      <div className="flex flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Mentor application</h1>
          <p className="mt-1 text-sm text-muted">
            Mentor applications are for adults. The grading test uses 20 learner prompts and needs{" "}
            {Math.round(MENTOR_PASS_RATE * 100)}% exact agreement.
          </p>
        </div>

        {user.account_kind !== "adult" ? (
          <Card>
            <CardHeader>
              <CardTitle>Adults only</CardTitle>
              <CardDescription>
                Pendix mentor applications are open to adults aged 18 and over. Your account cannot open this
                application.
              </CardDescription>
            </CardHeader>
          </Card>
        ) : applicationQuery.isLoading ? (
          <Skeleton className="h-64 w-full" />
        ) : application ? (
          <MentorStatusPanel
            data={application}
            onChanged={async () => {
              await queryClient.invalidateQueries({ queryKey: ["mentor-application"] })
            }}
          />
        ) : (
          <MentorApplicationForm
            onSubmitted={async () => {
              await queryClient.invalidateQueries({ queryKey: ["mentor-application"] })
            }}
          />
        )}
      </div>
    </AppShell>
  )
}

function MentorApplicationForm({ onSubmitted }: { readonly onSubmitted: () => Promise<void> }) {
  const { showToast } = useToast()
  const [legalName, setLegalName] = useState("")
  const [country, setCountry] = useState(MENTOR_COUNTRIES[0]?.code ?? "NG")
  const [timezone, setTimezone] = useState("UTC")
  const [languages, setLanguages] = useState<string[]>(["english"])
  const [stacks, setStacks] = useState<string[]>([])
  const [years, setYears] = useState(0)
  const [profileUrl, setProfileUrl] = useState("")
  const [bio, setBio] = useState("")
  const [availability, setAvailability] = useState("")
  const [wantsTeens, setWantsTeens] = useState(false)
  const [terms, setTerms] = useState(false)
  const [idDocument, setIdDocument] = useState<File | null>(null)
  const [formError, setFormError] = useState<string | null>(null)

  const submit = useMutation({
    mutationFn: async () => {
      if (!idDocument) throw new Error("Upload an ID document.")
      if (idDocument.size > MENTOR_MAX_ID_BYTES) throw new Error("The ID document must be 5 MB or smaller.")
      if (!MENTOR_ID_CONTENT_TYPES.includes(idDocument.type as (typeof MENTOR_ID_CONTENT_TYPES)[number])) {
        throw new Error("Use a PDF, JPEG, PNG or WebP ID document.")
      }
      const data_base64 = await readFileBase64(idDocument)
      return apiFetch<MentorApplicationResponse>("/mentor/application", {
        method: "POST",
        body: JSON.stringify({
          legal_name: legalName.trim(),
          country,
          timezone: timezone.trim(),
          languages,
          stacks,
          years_experience: years,
          profile_url: profileUrl.trim(),
          bio: bio.trim(),
          weekly_availability: availability.trim(),
          wants_teens: wantsTeens,
          mentor_terms_accepted: terms,
          id_document: {
            file_name: idDocument.name,
            content_type: idDocument.type,
            data_base64,
          },
        }),
      })
    },
    onSuccess: async () => {
      showToast({ title: "Application received", description: "The grading test is now available." })
      await onSubmitted()
    },
    onError: (error) => {
      setFormError(
        error instanceof ApiClientError || error instanceof Error ? error.message : "Could not submit the application.",
      )
    },
  })

  function toggle(values: string[], setValues: (next: string[]) => void, id: string) {
    setValues(values.includes(id) ? values.filter((value) => value !== id) : [...values, id])
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    setFormError(null)
    submit.mutate()
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Apply to mentor</CardTitle>
        <CardDescription>
          Tell us about your teaching experience. The ID document is stored privately and is only opened by admins.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="flex flex-col gap-5">
          <div className="grid gap-4 sm:grid-cols-2">
            <Input label="Legal name" required value={legalName} onChange={(event) => setLegalName(event.target.value)} />
            <Select
              label="Country"
              value={country}
              onValueChange={setCountry}
              options={MENTOR_COUNTRIES.map((item) => ({ value: item.code, label: item.name }))}
            />
            <Input label="Time zone" required value={timezone} onChange={(event) => setTimezone(event.target.value)} />
            <Input
              label="Years of experience"
              type="number"
              min={0}
              max={60}
              required
              value={years}
              onChange={(event) => setYears(Number(event.target.value) || 0)}
            />
            <Input
              label="LinkedIn or GitHub"
              type="url"
              required
              value={profileUrl}
              onChange={(event) => setProfileUrl(event.target.value)}
              placeholder="https://github.com/your-name"
            />
            <Input
              label="Weekly availability"
              required
              value={availability}
              onChange={(event) => setAvailability(event.target.value)}
              placeholder="10 hours per week"
            />
          </div>

          <div>
            <p className="text-sm font-medium text-ink">Languages</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              {MENTOR_LANGUAGES.map((language: MentorOption) => (
                <label key={language.id} className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={languages.includes(language.id)}
                    onChange={() => toggle(languages, setLanguages, language.id)}
                    className="h-4 w-4 accent-ink"
                  />
                  {language.label}
                </label>
              ))}
            </div>
          </div>

          <div>
            <p className="text-sm font-medium text-ink">Stacks</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              {MENTOR_STACKS.map((stack: MentorOption) => (
                <label key={stack.id} className="flex items-center gap-2 text-sm text-ink">
                  <input
                    type="checkbox"
                    checked={stacks.includes(stack.id)}
                    onChange={() => toggle(stacks, setStacks, stack.id)}
                    className="h-4 w-4 accent-ink"
                  />
                  {stack.label}
                </label>
              ))}
            </div>
          </div>

          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
            Short bio
            <textarea
              required
              minLength={20}
              maxLength={1500}
              rows={4}
              value={bio}
              onChange={(event) => setBio(event.target.value)}
              className="w-full rounded-pendix border border-line bg-white px-3 py-2 text-sm text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-hot-orange"
            />
          </label>

          <label className="flex flex-col gap-1.5 text-sm font-medium text-ink">
            ID document
            <input
              type="file"
              required
              accept="application/pdf,image/jpeg,image/png,image/webp"
              onChange={(event) => setIdDocument(event.target.files?.[0] ?? null)}
              className="w-full rounded-pendix border border-line bg-white px-3 py-2 text-sm text-ink file:mr-3 file:rounded-pendix file:border-0 file:bg-off-white file:px-3 file:py-1.5 file:text-sm file:font-medium file:text-ink"
            />
            <span className="text-xs font-normal text-muted">PDF, JPEG, PNG or WebP. Maximum 5 MB.</span>
          </label>

          <label className="flex items-start gap-2.5 text-sm text-ink">
            <input
              type="checkbox"
              checked={wantsTeens}
              onChange={(event) => setWantsTeens(event.target.checked)}
              className="mt-0.5 h-4 w-4 accent-ink"
            />
            I want to mentor teen learners. Teen matching follows the guardian and safety rules.
          </label>

          <label className="flex items-start gap-2.5 text-sm text-ink">
            <input
              type="checkbox"
              required
              checked={terms}
              onChange={(event) => setTerms(event.target.checked)}
              className="mt-0.5 h-4 w-4 accent-ink"
            />
            I agree to the Pendix mentor terms, version {MENTOR_TERMS_VERSION}.
          </label>

          {formError ? (
            <div role="alert" className="rounded-pendix border border-ink bg-off-white px-3 py-2 text-sm text-ink">
              {formError}
            </div>
          ) : null}

          <div>
            <Button type="submit" variant="accent" disabled={submit.isPending || !terms || !idDocument}>
              {submit.isPending ? "Submitting..." : "Submit application"}
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

function MentorStatusPanel({
  data,
  onChanged,
}: {
  readonly data: MentorApplicationResponse
  readonly onChanged: () => Promise<void>
}) {
  const { showToast } = useToast()
  const [prompts, setPrompts] = useState<readonly MentorTestPrompt[] | null>(null)
  const [answers, setAnswers] = useState<Readonly<Record<string, PromptScores>>>({})
  const [result, setResult] = useState<MentorTestResult | null>(null)

  useEffect(() => {
    if (!prompts) return
    setAnswers(Object.fromEntries(prompts.map((prompt) => [prompt.id, baseScores()])))
  }, [prompts])

  const start = useMutation({
    mutationFn: () => apiFetch<MentorTestStartResponse>("/mentor/test/start", { method: "POST" }),
    onSuccess: (body) => {
      setPrompts(body.prompts)
      setResult(null)
    },
  })

  const submit = useMutation({
    mutationFn: () =>
      apiFetch<MentorTestResult>("/mentor/test/submit", {
        method: "POST",
        body: JSON.stringify({
          answers: (prompts ?? []).map((prompt) => ({
            prompt_id: prompt.id,
            scores: answers[prompt.id] ?? baseScores(),
          })),
        }),
      }),
    onSuccess: async (body) => {
      setResult(body)
      setPrompts(null)
      showToast({
        title: body.passed ? "You passed the mentor test" : "Mentor test result saved",
        description: body.passed ? "The team will contact you about the interview." : "Check the retake date below.",
      })
      await onChanged()
    },
  })

  const status = data.application.status
  const score = result?.exact_match_rate ?? data.test.last_score

  return (
    <div className="flex flex-col gap-5">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle>{data.application.legal_name || "Your mentor application"}</CardTitle>
              <CardDescription>Application status and grading test.</CardDescription>
            </div>
            <Badge variant={status === "active" ? "score" : "neutral"}>{STATUS_LABELS[status] ?? status}</Badge>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-4 text-sm">
          <p className="text-ink">
            {data.application.country} · {data.application.timezone} · {data.application.years_experience} years
          </p>
          <p className="text-muted">{data.application.bio}</p>
          {score !== null ? (
            <p className="text-ink">
              Last test score: <strong>{Math.round(score * 100)}%</strong>{" "}
              {data.test.last_passed === false ? "· Retake after " + shortDate(data.test.retake_available_at) : ""}
            </p>
          ) : null}
          {data.test.retake_available_at && data.test.can_start === false && status === "test_failed" ? (
            <p className="text-muted">Your retake opens on {shortDate(data.test.retake_available_at)}.</p>
          ) : null}
          {status === "test_passed" ? (
            <p className="text-ink">You passed the grading test. We will contact you about the interview.</p>
          ) : null}
          {status === "interview_scheduled" ? <p className="text-ink">Your interview is scheduled.</p> : null}
          {status === "probation" ? <p className="text-ink">You are on probation with capacity for 5 learners.</p> : null}
          {status === "active" ? <p className="text-ink">You are an active mentor with capacity for 20 learners.</p> : null}
          {(status === "rejected" || status === "suspended" || status === "removed") ? (
            <p className="text-ink">This application is not active. Contact the Pendix team if you need help.</p>
          ) : null}

          {data.test.can_start && !prompts ? (
            <div>
              <Button variant="accent" onClick={() => start.mutate()} disabled={start.isPending}>
                {start.isPending
                  ? "Starting..."
                  : data.test.current_attempt
                    ? "Resume grading test"
                    : "Start grading test"}
              </Button>
              {start.isError ? (
                <p className="mt-2 text-sm text-ink">
                  {start.error instanceof ApiClientError || start.error instanceof Error
                    ? start.error.message
                    : "Could not start the test."}
                </p>
              ) : null}
            </div>
          ) : null}
        </CardContent>
      </Card>

      {prompts ? (
        <section className="flex flex-col gap-4" aria-label="Mentor grading test">
          <div>
            <h2 className="text-lg font-semibold tracking-tight text-ink">Grade 20 learner prompts</h2>
            <p className="mt-1 text-sm text-muted">
              Score each criterion from 0 to 2. You need {Math.round(MENTOR_PASS_RATE * 100)}% exact agreement. Human
              scores are not shown.
            </p>
          </div>
          {prompts.map((prompt, index) => (
            <Card key={prompt.id}>
              <CardHeader>
                <CardDescription>Prompt {index + 1}</CardDescription>
                <CardTitle className="text-base font-medium leading-snug">{prompt.prompt}</CardTitle>
                <CardDescription>{prompt.context_note}</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid gap-3 sm:grid-cols-5">
                  {RUBRIC_CRITERIA.map((criterion) => (
                    <Select
                      key={criterion}
                      label={`${RUBRIC[criterion].label} for prompt ${index + 1}`}
                      value={String(answers[prompt.id]?.[criterion] ?? 1)}
                      onValueChange={(value) =>
                        setAnswers((current) => ({
                          ...current,
                          [prompt.id]: { ...(current[prompt.id] ?? baseScores()), [criterion]: Number(value) },
                        }))
                      }
                      options={scoreOptions()}
                    />
                  ))}
                </div>
              </CardContent>
            </Card>
          ))}
          <div>
            <Button variant="accent" onClick={() => submit.mutate()} disabled={submit.isPending}>
              {submit.isPending ? "Scoring..." : "Submit grading test"}
            </Button>
            {submit.isError ? (
              <p className="mt-2 text-sm text-ink">
                {submit.error instanceof ApiClientError || submit.error instanceof Error
                  ? submit.error.message
                  : "Could not submit the test."}
              </p>
            ) : null}
          </div>
        </section>
      ) : null}

      {result ? (
        <Card>
          <CardHeader>
            <CardTitle>{result.passed ? "Test passed" : "Test not passed"}</CardTitle>
            <CardDescription>
              {Math.round(result.exact_match_rate * 100)}% exact agreement.{" "}
              {result.retake_available_at
                ? `You can retake the test after ${shortDate(result.retake_available_at)}.`
                : result.passed
                  ? "The team will contact you about the interview."
                  : "This was your final attempt."}
            </CardDescription>
          </CardHeader>
        </Card>
      ) : null}
    </div>
  )
}
