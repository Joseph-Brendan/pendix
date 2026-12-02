import type { PlanEntitlements, PlanId } from "@pendix/shared/plans"

export interface PendixMcpAccount {
  readonly display_name: string
  readonly plan: PlanId
  readonly credits: number
  readonly entitlements: PlanEntitlements
  readonly offline?: boolean
}

export type PendixMcpAuth =
  | { readonly signedIn: true; readonly token: string; readonly account: PendixMcpAccount }
  | { readonly signedIn: false; readonly message: string }
