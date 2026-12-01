import { GROUP_SEAT_PLANS } from "@pendix/shared/groups"
import {
  GROUP_DISCOUNT_TIERS,
  PLANS,
  priceFor,
  type BillingPeriod,
  type PaidPlanId,
} from "@pendix/shared/plans"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Link, useNavigate, useSearch } from "@tanstack/react-router"
import { useEffect, useState, type FormEvent } from "react"
import { AppShell } from "../components/AppShell.js"
import { ReviewQueue } from "../components/ReviewQueue.js"
import {
  ApiClientError,
  apiFetch,
  formatMoney,
  type DashboardResponse,
  type GroupDetail,
  type GroupInviteInfo,
  type GroupsResponse,
  type GroupSummary,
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
  useToast,
} from "../ui/index.js"

function shortDate(iso: string | null): string {
  return iso ? iso.slice(0, 10) : "Not yet"
}

function roleLabel(role: GroupSummary["role"]): string {
  if (role === "owner") return "Owner"
  if (role === "instructor") return "Instructor"
  return "Member"
}

export function GroupsPage() {
  const navigate = useNavigate()
  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })
  const groupsQuery = useQuery({
    queryKey: ["groups"],
    queryFn: () => apiFetch<GroupsResponse>("/groups"),
    enabled: Boolean(meQuery.data),
  })

  useEffect(() => {
    if (meQuery.isError) {
      void navigate({ to: "/signin", search: { redirect: "/groups" } })
    }
  }, [meQuery.isError, navigate])

  if (meQuery.isLoading) {
    return (
      <main className="min-h-screen bg-off-white p-8">
        <Skeleton className="mx-auto h-48 max-w-5xl" />
      </main>
    )
  }
  if (!meQuery.data) return null

  const groups = groupsQuery.data?.groups ?? []

  return (
    <AppShell user={meQuery.data}>
      <div className="flex flex-col gap-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Group</h1>
          <p className="mt-1 text-sm text-muted">
            Your cohort, seats, instructors, settings and weekly review queue.
          </p>
        </div>

        {groupsQuery.isLoading ? <Skeleton className="h-56 w-full" /> : null}

        {!groupsQuery.isLoading && groups.length === 0 ? (
          <CreateGroupPanel />
        ) : null}

        {groups.map((group) =>
          group.role === "member" ? (
            <MemberGroupPanel key={group.id} group={group} />
          ) : (
            <StaffGroupPanel key={group.id} group={group} />
          ),
        )}
      </div>
    </AppShell>
  )
}

function CreateGroupPanel() {
  const [name, setName] = useState("My group")
  const [plan, setPlan] = useState<PaidPlanId>("solo")
  const [period, setPeriod] = useState<BillingPeriod>("monthly")
  const [seats, setSeats] = useState(5)
  const [checkoutLink, setCheckoutLink] = useState<string | null>(null)
  const createGroup = useMutation({
    mutationFn: () =>
      apiFetch<{ link: string }>("/billing/groups/checkout", {
        method: "POST",
        body: JSON.stringify({
          name: name.trim(),
          plan,
          period,
          seats,
        }),
      }),
    onSuccess: (data) => setCheckoutLink(data.link),
  })
  const estimate = priceFor(plan, period, seats)
  const discount = GROUP_DISCOUNT_TIERS.filter((tier) => seats >= tier.minSeats).at(-1)

  return (
    <Card>
      <CardHeader>
        <CardTitle>Create a group</CardTitle>
        <CardDescription>
          Buy seats for a bootcamp cohort. Group discounts apply from {GROUP_DISCOUNT_TIERS[0]?.minSeats ?? 5} seats.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form
          onSubmit={(event) => {
            event.preventDefault()
            createGroup.mutate()
          }}
          className="grid gap-3 sm:grid-cols-2"
        >
          <Input label="Group name" value={name} onChange={(event) => setName(event.target.value)} required />
          <Input
            label="Seats"
            type="number"
            min={1}
            max={1000}
            value={seats}
            onChange={(event) => setSeats(Math.max(1, Number(event.target.value) || 1))}
            required
          />
          <Select
            label="Seat plan"
            value={plan}
            onValueChange={(value) => setPlan(value as PaidPlanId)}
            options={GROUP_SEAT_PLANS.map((seat) => ({ value: seat, label: PLANS[seat].name }))}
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
          <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-3 rounded-pendix border border-line bg-off-white p-3">
            <p className="text-sm text-ink">
              Estimated {formatMoney(estimate)} for {seats} {PLANS[plan].name.toLowerCase()} seats
              {discount ? `, ${discount.discountPercent}% group discount` : ""}.
            </p>
            <Button type="submit" variant="accent" disabled={createGroup.isPending || !name.trim()}>
              {createGroup.isPending ? "Starting checkout..." : "Create group"}
            </Button>
          </div>
        </form>
        {createGroup.isError ? (
          <p className="text-sm text-ink">
            {createGroup.error instanceof ApiClientError ? createGroup.error.message : "Could not start checkout."}
          </p>
        ) : null}
        {checkoutLink ? (
          <p className="rounded-pendix border border-line bg-orange-tint p-3 text-sm text-ink">
            <a href={checkoutLink} className="font-medium underline underline-offset-4">
              Continue to secure payment
            </a>{" "}
            to activate the seats.
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}

function StaffGroupPanel({ group }: { readonly group: GroupSummary }) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const detailQuery = useQuery({
    queryKey: ["group", group.id],
    queryFn: () => apiFetch<GroupDetail>(`/groups/${group.id}`),
  })
  const [name, setName] = useState(group.name)
  const [gradeVisibility, setGradeVisibility] = useState(group.grade_visibility)
  const [teachLock, setTeachLock] = useState(group.teach_lock)
  const [inviteEmail, setInviteEmail] = useState("")
  const [inviteRole, setInviteRole] = useState("member")
  const [seatCheckout, setSeatCheckout] = useState<{
    readonly link: string
    readonly amount_cents: number
    readonly currency: string
  } | null>(null)

  useEffect(() => {
    if (!detailQuery.data) return
    setName(detailQuery.data.name)
    setGradeVisibility(detailQuery.data.grade_visibility)
    setTeachLock(detailQuery.data.teach_lock)
  }, [detailQuery.data])

  const isOwner = group.role === "owner"

  const saveSettings = useMutation({
    mutationFn: () =>
      apiFetch(`/groups/${group.id}/settings`, {
        method: "PATCH",
        body: JSON.stringify({ name: name.trim(), grade_visibility: gradeVisibility, teach_lock: teachLock }),
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["group", group.id] }),
        queryClient.invalidateQueries({ queryKey: ["groups"] }),
        queryClient.invalidateQueries({ queryKey: ["me"] }),
      ])
      showToast({ title: "Group settings saved" })
    },
    onError: (error) => {
      showToast({
        title: "Could not save settings",
        description: error instanceof ApiClientError ? error.message : "Try again.",
      })
    },
  })

  const inviteMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/groups/${group.id}/invites`, {
        method: "POST",
        body: JSON.stringify({ email: inviteEmail.trim(), role: inviteRole }),
      }),
    onSuccess: async () => {
      setInviteEmail("")
      await queryClient.invalidateQueries({ queryKey: ["group", group.id] })
      showToast({ title: "Invite sent", description: "The invite email includes a join link that expires in 7 days." })
    },
    onError: (error) => {
      showToast({
        title: "Could not send invite",
        description: error instanceof ApiClientError ? error.message : "Check the email and try again.",
      })
    },
  })

  const updateMember = useMutation({
    mutationFn: (input: { readonly userId: string; readonly role?: string; readonly seatPlan?: string }) =>
      apiFetch<{
        readonly checkout: { readonly link: string; readonly amount_cents: number; readonly currency: string } | null
      }>(`/groups/${group.id}/members/${input.userId}`, {
        method: "PATCH",
        body: JSON.stringify({
          ...(input.role ? { role: input.role } : {}),
          ...(input.seatPlan ? { seat_plan: input.seatPlan } : {}),
        }),
      }),
    onSuccess: async (data) => {
      setSeatCheckout(data.checkout)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["group", group.id] }),
        queryClient.invalidateQueries({ queryKey: ["groups"] }),
      ])
      showToast({ title: "Member updated" })
    },
    onError: (error) => {
      showToast({
        title: "Could not update member",
        description: error instanceof ApiClientError ? error.message : "Try again.",
      })
    },
  })

  const removeMember = useMutation({
    mutationFn: (userId: string) =>
      apiFetch(`/groups/${group.id}/members/${userId}`, { method: "DELETE" }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["group", group.id] }),
        queryClient.invalidateQueries({ queryKey: ["groups"] }),
      ])
      showToast({ title: "Member removed", description: "The seat is free and their group entitlements have ended." })
    },
    onError: (error) => {
      showToast({
        title: "Could not remove member",
        description: error instanceof ApiClientError ? error.message : "Try again.",
      })
    },
  })

  const revokeInvite = useMutation({
    mutationFn: (inviteId: string) =>
      apiFetch(`/groups/${group.id}/invites/${inviteId}`, { method: "DELETE" }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["group", group.id] })
    },
  })

  function submitInvite(event: FormEvent) {
    event.preventDefault()
    inviteMutation.mutate()
  }

  const detail = detailQuery.data
  const members = detail?.members ?? []
  const invites = detail?.invites ?? []
  const seats = detail?.seats ?? group.seats

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>{group.name}</CardTitle>
            <CardDescription>
              {roleLabel(group.role)} view. {seats.used} of {seats.total} seats used. Period ends{" "}
              {shortDate(group.period_end)}.
            </CardDescription>
          </div>
          <Badge variant="neutral">{roleLabel(group.role)}</Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-8">
        {detailQuery.isLoading ? <Skeleton className="h-48 w-full" /> : null}

        <section className="flex flex-col gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Members</h2>
            <p className="text-sm text-muted">Seat type, last active and average score. Private scores stay hidden.</p>
          </div>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Member</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Seat</TableHead>
                <TableHead>Last active</TableHead>
                <TableHead>Average score</TableHead>
                {isOwner ? <TableHead>Actions</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((member) => (
                <TableRow key={member.user_id}>
                  <TableCell>
                    <div className="font-medium">{member.display_name}</div>
                    <div className="text-xs text-muted">{member.email}</div>
                  </TableCell>
                  <TableCell>{roleLabel(member.role)}</TableCell>
                  <TableCell>{member.seat_plan ?? "Staff"}</TableCell>
                  <TableCell className="text-xs text-muted">{shortDate(member.last_active_at)}</TableCell>
                  <TableCell>
                    {member.average_score !== null ? (
                      <Badge variant="score">{member.average_score}/10</Badge>
                    ) : (
                      <span className="text-xs text-muted">Hidden</span>
                    )}
                  </TableCell>
                  {isOwner ? (
                    <TableCell>
                      {member.role === "owner" ? (
                        <span className="text-xs text-muted">Owner</span>
                      ) : (
                        <div className="flex flex-wrap items-center gap-2">
                          <Select
                            label={`Role for ${member.display_name}`}
                            value={member.role}
                            onValueChange={(role) =>
                              updateMember.mutate({
                                userId: member.user_id,
                                role,
                                seatPlan: role === "member" ? (member.seat_plan ?? "solo") : undefined,
                              })
                            }
                            options={[
                              { value: "member", label: "Member" },
                              { value: "instructor", label: "Instructor" },
                            ]}
                          />
                          {member.role === "member" ? (
                            <Select
                              label={`Seat for ${member.display_name}`}
                              value={member.seat_plan ?? GROUP_SEAT_PLANS[0]}
                              onValueChange={(seat) => updateMember.mutate({ userId: member.user_id, seatPlan: seat })}
                              options={GROUP_SEAT_PLANS.map((seat) => ({
                                value: seat,
                                label: PLANS[seat].name,
                              }))}
                            />
                          ) : null}
                          <Button variant="danger" size="sm" onClick={() => removeMember.mutate(member.user_id)}>
                            Remove
                          </Button>
                        </div>
                      )}
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {seatCheckout ? (
            <p className="rounded-pendix border border-line bg-orange-tint p-3 text-sm text-ink">
              Mentored seat upgrade ready. A prorated charge of{" "}
              {formatMoney(seatCheckout.amount_cents, seatCheckout.currency)} is ready.{" "}
              <a href={seatCheckout.link} className="font-medium underline underline-offset-4">
                Pay to activate the seat
              </a>
              . Matching starts in Step 35 after payment.
            </p>
          ) : null}
        </section>

        <section className="flex flex-col gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Invites</h2>
            <p className="text-sm text-muted">Invites use a seat when the invited learner joins.</p>
          </div>
          {isOwner ? (
            <form onSubmit={submitInvite} className="grid gap-3 rounded-pendix border border-line bg-off-white p-4 sm:grid-cols-[1fr_180px_auto] sm:items-end">
              <Input
                label="Email"
                type="email"
                required
                value={inviteEmail}
                onChange={(event) => setInviteEmail(event.target.value)}
                placeholder="learner@example.com"
              />
              <Select
                label="Invite as"
                value={inviteRole}
                onValueChange={setInviteRole}
                options={[
                  { value: "member", label: "Member" },
                  { value: "instructor", label: "Instructor" },
                ]}
              />
              <Button type="submit" variant="accent" disabled={inviteMutation.isPending || !inviteEmail.trim()}>
                {inviteMutation.isPending ? "Sending..." : "Send invite"}
              </Button>
            </form>
          ) : null}
          {invites.length === 0 ? (
            <p className="text-sm text-muted">No invites yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Email</TableHead>
                  <TableHead>Role</TableHead>
                  <TableHead>Seat</TableHead>
                  <TableHead>Status</TableHead>
                  {isOwner ? <TableHead>Actions</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {invites.map((invite) => (
                  <TableRow key={invite.id}>
                    <TableCell>{invite.email}</TableCell>
                    <TableCell>{roleLabel(invite.role)}</TableCell>
                    <TableCell>{invite.seat_plan ?? "Staff"}</TableCell>
                    <TableCell className="text-xs text-muted">
                      {invite.accepted_at ? `Joined ${shortDate(invite.accepted_at)}` : `Expires ${shortDate(invite.expires_at)}`}
                    </TableCell>
                    {isOwner ? (
                      <TableCell>
                        {invite.accepted_at ? null : (
                          <Button variant="ghost" size="sm" onClick={() => revokeInvite.mutate(invite.id)}>
                            Revoke
                          </Button>
                        )}
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </section>

        <section className="flex flex-col gap-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Settings</h2>
            <p className="text-sm text-muted">Grade visibility, class teach lock and group name.</p>
          </div>
          {isOwner ? (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                saveSettings.mutate()
              }}
              className="grid gap-3 rounded-pendix border border-line bg-off-white p-4 sm:grid-cols-3"
            >
              <Input label="Group name" value={name} onChange={(event) => setName(event.target.value)} required />
              <Select
                label="Grade visibility"
                value={gradeVisibility}
                onValueChange={(value) => setGradeVisibility(value as GroupSummary["grade_visibility"])}
                options={[
                  { value: "owner_only", label: "Owner only" },
                  { value: "owner_and_member", label: "Owner and member" },
                  { value: "member_decides", label: "Member decides" },
                ]}
              />
              <Select
                label="Teach lock"
                value={teachLock}
                onValueChange={(value) => setTeachLock(value as GroupSummary["teach_lock"])}
                options={[
                  { value: "off", label: "Off" },
                  { value: "on", label: "On" },
                ]}
              />
              <div className="sm:col-span-3">
                <Button type="submit" variant="primary" disabled={saveSettings.isPending}>
                  {saveSettings.isPending ? "Saving..." : "Save group settings"}
                </Button>
              </div>
            </form>
          ) : (
            <p className="text-sm text-muted">
              Grades: {group.grade_visibility.replaceAll("_", " ")}. Teach lock: {group.teach_lock}.
            </p>
          )}
        </section>

        <ReviewQueue endpoint={`/groups/${group.id}/review-queue`} />
      </CardContent>
    </Card>
  )
}

function MemberGroupPanel({ group }: { readonly group: GroupSummary }) {
  const queryClient = useQueryClient()
  const { showToast } = useToast()
  const dashboardQuery = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => apiFetch<DashboardResponse>("/me/dashboard"),
  })
  const shareGrades = useMutation({
    mutationFn: (shared: boolean) =>
      apiFetch(`/groups/${group.id}/me/share-grades`, {
        method: "POST",
        body: JSON.stringify({ shared }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["groups"] })
      showToast({ title: "Grade sharing updated" })
    },
  })

  const gradesAllowed = group.grade_visibility !== "owner_only"
  const dashboard = dashboardQuery.data

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle>{group.name}</CardTitle>
            <CardDescription>
              Member. Seat: {group.seat_plan ?? "Solo"}. Ends {shortDate(group.ends_at)}.
            </CardDescription>
          </div>
          <Badge variant="neutral">Member</Badge>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <p className="text-sm text-muted">
          {group.seats.used} of {group.seats.total} seats used. Grades are{" "}
          {group.grade_visibility === "owner_only"
            ? "private to the owner"
            : group.grade_visibility === "member_decides"
              ? "shared with instructors only when you choose"
              : "visible to you and your instructors"}
          .
        </p>

        {group.grade_visibility === "member_decides" ? (
          <label className="flex cursor-pointer items-start gap-2.5 rounded-pendix border border-line bg-off-white p-4 text-sm text-ink">
            <input
              type="checkbox"
              checked={group.grade_shared}
              onChange={(event) => shareGrades.mutate(event.target.checked)}
              className="mt-0.5 h-4 w-4 accent-ink"
            />
            <span>
              <strong className="font-medium">Share my grades with instructors</strong>
              <span className="block text-xs text-muted">
                Your owner always sees grades. Instructors see them only while this is on.
              </span>
            </span>
          </label>
        ) : null}

        {!gradesAllowed ? (
          <p className="rounded-pendix border border-line bg-off-white p-4 text-sm text-ink">
            Your group keeps grades private to the owner. You can still use lessons and sessions, but scores are hidden here.
          </p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-3">
            <Card>
              <CardHeader>
                <CardDescription>This week</CardDescription>
                <CardTitle>{dashboard?.this_week.prompt_score ?? "No data"}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader>
                <CardDescription>Understanding</CardDescription>
                <CardTitle>{dashboard?.this_week.understanding_score ?? "No data"}</CardTitle>
              </CardHeader>
            </Card>
            <Card>
              <CardHeader>
                <CardDescription>Graded sessions</CardDescription>
                <CardTitle>{dashboard?.this_week.graded_sessions ?? 0}</CardTitle>
              </CardHeader>
            </Card>
          </div>
        )}

        {gradesAllowed ? (
          <p className="text-sm text-muted">
            Open <Link to="/sessions" className="font-medium text-ink underline underline-offset-4">Sessions</Link> to see
            every prompt score, reason and improved prompt.
          </p>
        ) : null}
      </CardContent>
    </Card>
  )
}

export function GroupJoinPage() {
  const search = useSearch({ from: "/groups/join" })
  const navigate = useNavigate()
  const token = typeof search.token === "string" ? search.token : ""
  const meQuery = useQuery({
    queryKey: ["me"],
    queryFn: () => apiFetch<MeResponse>("/me"),
    retry: false,
  })
  const inviteQuery = useQuery({
    queryKey: ["group-invite", token],
    queryFn: () => apiFetch<GroupInviteInfo>(`/groups/invites/${encodeURIComponent(token)}`),
    enabled: token.length > 0,
    retry: false,
  })
  const acceptMutation = useMutation({
    mutationFn: () =>
      apiFetch(`/groups/invites/${encodeURIComponent(token)}/accept`, { method: "POST" }),
    onSuccess: async () => {
      await navigate({ to: "/groups" })
    },
  })

  const redirect = `/groups/join?token=${encodeURIComponent(token)}`

  return (
    <main className="min-h-screen bg-off-white p-6">
      <div className="mx-auto max-w-xl">
        <Card>
          <CardHeader>
            <CardTitle>Join a Pendix group</CardTitle>
            <CardDescription>
              {inviteQuery.data ? `${inviteQuery.data.group_name} invited ${inviteQuery.data.email}.` : "Loading invite..."}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {!token ? <p className="text-sm text-ink">This invite link is missing a token.</p> : null}
            {inviteQuery.isError ? <p className="text-sm text-ink">This invite is not valid or has expired.</p> : null}
            {inviteQuery.data?.requires_guardian ? (
              <p className="rounded-pendix border border-line bg-off-white p-3 text-sm text-ink">
                A parent or guardian must approve this teen account before it can join.
              </p>
            ) : null}
            {meQuery.isError ? (
              <Link
                to="/signin"
                search={{ redirect }}
                className="inline-flex h-10 items-center justify-center rounded-pendix bg-hot-orange px-4 text-sm font-semibold text-ink"
              >
                Sign in to join
              </Link>
            ) : (
              <Button
                variant="accent"
                onClick={() => acceptMutation.mutate()}
                disabled={!inviteQuery.data || inviteQuery.data.accepted_at !== null || acceptMutation.isPending}
              >
                {acceptMutation.isPending ? "Joining..." : "Join group"}
              </Button>
            )}
            {acceptMutation.isError ? (
              <p className="text-sm text-ink">
                {acceptMutation.error instanceof ApiClientError
                  ? acceptMutation.error.message
                  : "Could not join this group."}
              </p>
            ) : null}
          </CardContent>
        </Card>
      </div>
    </main>
  )
}
