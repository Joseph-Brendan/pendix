import { useMutation, useQuery } from "@tanstack/react-query"
import { useSearch } from "@tanstack/react-router"
import { useState } from "react"
import { AuthShell } from "../components/AuthShell.js"
import { ApiClientError, apiFetch } from "../lib/api.js"
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Skeleton } from "../ui/index.js"

interface ApprovalInfo {
  readonly teen_display_name: string
  readonly status: "pending" | "approved"
}

export function GuardianSkillRecordPage() {
  const { token } = useSearch({ from: "/guardian/skill-record" })
  const [approved, setApproved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const infoQuery = useQuery({
    queryKey: ["guardian-skill-record", token],
    queryFn: () =>
      apiFetch<ApprovalInfo>(`/guardian/skill-record/approval?token=${encodeURIComponent(token ?? "")}`),
    enabled: Boolean(token),
    retry: false,
  })
  const approveMutation = useMutation({
    mutationFn: () =>
      apiFetch("/guardian/skill-record/approval", {
        method: "POST",
        body: JSON.stringify({ token }),
      }),
    onSuccess: () => {
      setError(null)
      setApproved(true)
    },
    onError: (err) => {
      setError(err instanceof ApiClientError ? err.message : "Could not approve the skill record.")
    },
  })

  return (
    <AuthShell>
      <Card>
        <CardHeader>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {approved || infoQuery.data?.status === "approved"
              ? "Skill record approved"
              : "Approve a public skill record"}
          </h1>
          <CardDescription>
            {approved || infoQuery.data?.status === "approved"
              ? "The public link can now be opened. It shows the teen's display name only."
              : "A public Pendix skill record shows weekly scores, assessments and approved mentor endorsements."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {!token ? (
            <p className="text-sm text-ink">This approval link is missing a token.</p>
          ) : infoQuery.isLoading ? (
            <Skeleton className="h-20 w-full" />
          ) : infoQuery.isError ? (
            <p className="text-sm text-ink">This approval link is invalid or expired.</p>
          ) : approved || infoQuery.data?.status === "approved" ? (
            <p className="text-sm text-ink">You can close this page. The public link is live.</p>
          ) : (
            <>
              <p className="text-sm text-ink">
                {infoQuery.data?.teen_display_name} wants to share their Pendix skill record.
              </p>
              <p className="text-sm text-muted">
                The public page shows their display name only. It does not show email, date of birth, school or city.
              </p>
              {error ? <p className="text-sm text-ink">{error}</p> : null}
              <div>
                <Button
                  variant="accent"
                  onClick={() => approveMutation.mutate()}
                  disabled={approveMutation.isPending}
                >
                  {approveMutation.isPending ? "Approving..." : "Approve public skill record"}
                </Button>
              </div>
            </>
          )}
        </CardContent>
      </Card>
    </AuthShell>
  )
}
