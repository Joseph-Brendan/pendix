export interface WhoamiData {
  readonly signed_in: boolean
  readonly message?: string
  readonly display_name?: string
  readonly plan?: string
  readonly credits?: number
}

export interface SessionRow {
  readonly id: string
  readonly project: string
  readonly status: string
  readonly score: number | null
  readonly time: string
}

export interface SidebarModel {
  readonly available: boolean
  readonly signedIn: boolean
  readonly displayName: string | null
  readonly plan: string | null
  readonly credits: number | null
  readonly sessions: readonly SessionRow[]
}

export interface NoticeState {
  readonly message: string
  readonly actions: readonly string[]
}

export interface ExtensionState {
  readonly statusBarText: string
  readonly statusBarTooltip: string
  readonly statusBarColor: string | undefined
  readonly sidebar: SidebarModel | null
  readonly sidebarHtml: string
  readonly lastNotice: NoticeState | null
  readonly lastPromptReference: string | null
  readonly lastTerminalCommand: string | null
}

export interface PendixApi {
  getState(): ExtensionState
  refresh(): Promise<void>
}
