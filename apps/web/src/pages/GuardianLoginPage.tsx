import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useSearch } from "@tanstack/react-router"
import { useEffect } from "react"
import { AuthShell } from "../components/AuthShell.js"
import { ApiClientError, apiFetch } from "../lib/api.js"
import { Button, Card, CardContent, CardDescription, CardHeader, Skeleton } from "../ui/index.js"

export function GuardianLoginPage() {
  const search = useSearch({ from: "/guardian/login" })
  const queryClient = useQueryClient()
  const token = typeof search.token === "string" ? search.token : ""

  const verifyQuery = useQuery({
    queryKey: ["guardian-login", token],
    queryFn: () =>
      apiFetch<{ ok: boolean; redirect: string }>(
        `/guardian/login-link/verify?token=${encodeURIComponent(token)}`,
      ),
    enabled: token.length > 0,
    retry: false,
    refetchOnWindowFocus: false,
  })

  useEffect(() => {
    if (verifyQuery.isSuccess) void queryClient.invalidateQueries({ queryKey: ["me"] })
  }, [queryClient, verifyQuery.isSuccess])

  return (
    <AuthShell>
      <Card>
        <CardHeader>
          <h1 className="text-xl font-semibold tracking-tight text-ink">
            {verifyQuery.isSuccess ? "You are signed in" : "Guardian sign in"}
          </h1>
          <CardDescription>
            {verifyQuery.isSuccess
              ? "Your guardian view is ready. You can review the teen account and manage payments from your dashboard."
              : "We are checking your sign-in link."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {!token || verifyQuery.isError ? (
            <div role="alert" className="rounded-pendix border border-ink bg-off-white p-4 text-sm text-ink">
              {verifyQuery.error instanceof ApiClientError
                ? verifyQuery.error.message
                : "This sign-in link is invalid or expired. Ask for a new guardian sign-in email."}
            </div>
          ) : null}

          {token && verifyQuery.isLoading ? (
            <div className="space-y-3">
              <Skeleton className="h-5 w-2/3" />
              <Skeleton className="h-12 w-full" />
            </div>
          ) : null}

          {verifyQuery.isSuccess ? (
            <Link to="/guardian" className="inline-flex">
              <Button variant="accent">Go to your dashboard</Button>
            </Link>
          ) : null}
        </CardContent>
      </Card>
    </AuthShell>
  )
}
