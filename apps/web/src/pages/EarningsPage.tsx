import { MENTOR_COUNTRIES, MENTOR_MISSED_REVIEW_DEDUCTION_CENTS } from "@pendix/shared/mentors"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useEffect, useState } from "react"
import { AppShell } from "../components/AppShell.js"
import {
  API_URL,
  ApiClientError,
  apiFetch,
  formatMoney,
  type MeResponse,
  type MentorBank,
  type MentorEarningsOverview,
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
  return value ? value.slice(0, 10) : "Not yet"
}

export function EarningsPage() {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const [country, setCountry] = useState("NG")
  const [bankCode, setBankCode] = useState("")
  const [accountNumber, setAccountNumber] = useState("")

  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })
  const earningsQuery = useQuery({
    queryKey: ["mentor-earnings"],
    queryFn: () => apiFetch<MentorEarningsOverview>("/me/mentor/earnings"),
    enabled: Boolean(meQuery.data),
  })
  const banksQuery = useQuery({
    queryKey: ["mentor-payout-banks", country],
    queryFn: () =>
      apiFetch<{ banks: readonly MentorBank[] }>(
        `/me/mentor/payout/banks?country=${encodeURIComponent(country)}`,
      ),
    enabled: Boolean(meQuery.data) && country.length === 2,
  })

  useEffect(() => {
    const details = earningsQuery.data?.payout_details
    if (details) {
      setCountry(details.country)
      setBankCode(details.bank_code)
    }
  }, [earningsQuery.data?.payout_details])

  const saveMutation = useMutation({    mutationFn: () =>
      apiFetch("/me/mentor/payout-details", {
        method: "PUT",
        body: JSON.stringify({
          country,
          bank_code: bankCode,
          account_number: accountNumber.trim(),
        }),
      }),
    onSuccess: async () => {
      setAccountNumber("")
      showToast({
        title: "Payout details saved",
        description: "The account number is encrypted and only shown masked.",
      })
      await queryClient.invalidateQueries({ queryKey: ["mentor-earnings"] })
    },
    onError: (error) => {
      const message = error instanceof ApiClientError ? error.message : "Could not save payout details."
      showToast({ title: "Could not save payout details", description: message })
    },
  })

  async function downloadCsv() {
    const response = await fetch(`${API_URL}/me/mentor/earnings.csv`, { credentials: "include" })
    if (!response.ok) {
      showToast({ title: "Could not download CSV", description: "Try again in a moment." })
      return
    }
    const blob = await response.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement("a")
    link.href = url
    link.download = "pendix-mentor-earnings.csv"
    link.click()
    URL.revokeObjectURL(url)
  }

  if (meQuery.isLoading || earningsQuery.isLoading) {
    return (
      <main className="min-h-screen bg-off-white p-8">
        <Skeleton className="mx-auto h-64 max-w-5xl" />
      </main>
    )
  }
  if (!meQuery.data) return null
  const earnings = earningsQuery.data
  if (!earnings) {
    return (
      <AppShell user={meQuery.data}>
        <EmptyState title="Earnings unavailable" description="This page is only for mentors." />
      </AppShell>
    )
  }

  const currency = earnings.payout_details?.currency ?? "USD"
  const countryOptions = MENTOR_COUNTRIES.map((item) => ({
    value: item.code,
    label: `${item.name} (${item.currency})`,
  }))
  const bankOptions = (banksQuery.data?.banks ?? []).map((bank) => ({
    value: bank.code,
    label: bank.name,
  }))

  return (
    <AppShell user={meQuery.data}>
      <div className="flex flex-col gap-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-ink">Earnings</h1>
            <p className="mt-1 text-sm text-muted">
              Monthly mentor pay, missed review deductions and payout history.
            </p>
          </div>
          <Button variant="secondary" onClick={() => void downloadCsv()}>
            Download CSV
          </Button>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <Card>
            <CardHeader>
              <CardDescription>This month so far</CardDescription>
              <CardTitle>{formatMoney(earnings.this_month.gross_cents, currency)}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted">Before missed review deductions.</p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardDescription>Missed reviews</CardDescription>
              <CardTitle>{formatMoney(earnings.this_month.deductions_cents, currency)}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted">
                {formatMoney(MENTOR_MISSED_REVIEW_DEDUCTION_CENTS, currency)} for each missed learner review.
              </p>
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardDescription>Net this month</CardDescription>
              <CardTitle>{formatMoney(earnings.this_month.net_cents, currency)}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-xs text-muted">Paid after admin approval on the 5th.</p>
            </CardContent>
          </Card>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Payout details</CardTitle>
            <CardDescription>Use the country, bank and account number for your Flutterwave payout.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {earnings.payout_details ? (
              <div className="rounded-pendix border border-line bg-off-white p-3 text-sm text-ink">
                <p className="font-medium">
                  {earnings.payout_details.bank_name} · {earnings.payout_details.account_number_masked}
                </p>
                <p className="text-muted">
                  {earnings.payout_details.account_name} · {earnings.payout_details.currency} ·{" "}
                  {earnings.payout_details.country}
                </p>
                <p className="text-xs text-muted">
                  {earnings.payout_details.resolved ? "Account name confirmed by Flutterwave." : "Account name not resolved."}
                </p>
              </div>
            ) : (
              <p className="text-sm text-muted">No payout details yet.</p>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Select
                label="Country"
                value={country}
                onValueChange={(value) => {
                  setCountry(value)
                  setBankCode("")
                }}
                options={countryOptions}
              />
              <Select
                label="Bank"
                value={bankCode}
                onValueChange={setBankCode}
                options={bankOptions}
                placeholder={banksQuery.isLoading ? "Loading banks..." : "Choose a bank"}
              />
            </div>
            <Input
              label="Account number"
              value={accountNumber}
              onChange={(event) => setAccountNumber(event.target.value)}
              hint="The full number is encrypted. Only the last four digits are shown."
            />
            <div>
              <Button
                variant="accent"
                onClick={() => saveMutation.mutate()}
                disabled={saveMutation.isPending || !bankCode || accountNumber.trim().length < 4}
              >
                {saveMutation.isPending ? "Saving..." : "Save payout details"}
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Past payouts</CardTitle>
            <CardDescription>Flutterwave transfers after admin approval.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {earnings.past_payouts.length === 0 ? (
              <p className="text-sm text-muted">No payouts yet.</p>
            ) : (
              earnings.past_payouts.map((payout) => (
                <div
                  key={payout.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-pendix border border-line bg-off-white p-3"
                >
                  <div>
                    <p className="text-sm font-medium text-ink">
                      {payout.period_key} · {formatMoney(payout.amount_cents, payout.currency)}
                    </p>
                    <p className="text-xs text-muted">
                      {payout.reference} · paid {shortDate(payout.paid_at)}
                    </p>
                  </div>
                  <Badge variant={payout.status === "paid" ? "score" : "neutral"}>{payout.status}</Badge>
                </div>
              ))
            )}
          </CardContent>
        </Card>
      </div>
    </AppShell>
  )
}
