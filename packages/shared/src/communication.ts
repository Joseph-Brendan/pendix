export const MESSAGE_MAX_CHARS = 2000
export const MESSAGE_DIGEST_INTERVAL_MS = 60 * 60 * 1000
export const LATE_REPLY_WINDOW_MS = 48 * 60 * 60 * 1000
export const LATE_REPLY_FLAG_THRESHOLD = 3
export const RATING_WINDOW_DAYS = 90
export const FEEDBACK_MAX_DURATION_SECONDS = 5 * 60
export const FEEDBACK_MAX_BYTES = 100 * 1024 * 1024
export const FEEDBACK_LINK_TTL_MS = 24 * 60 * 60 * 1000
export const CALL_DURATION_MINUTES = 30

export const TEEN_CONTACT_BLOCKED_MESSAGE = "This message includes contact details, which aren't allowed"
export const ADULT_CONTACT_WARNING =
  "This message includes contact details or a link. Keep personal details private."

export type ContactDetailKind =
  | "phone"
  | "email"
  | "url"
  | "social_handle"
  | "spelled_number"
  | "messaging_app"

export interface ContactDetailDetection {
  readonly blocked: boolean
  readonly kinds: readonly ContactDetailKind[]
  readonly warning: string | null
}

const EMAIL_PATTERN = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i
const URL_PATTERN = /\b(?:https?:\/\/|www\.)[^\s<>"']+/i
const DOMAIN_PATTERN =
  /\b(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:com|net|org|io|dev|app|co|me|ly|gg|tv|xyz|info|biz|online|site|tech|store|club|space|website|uk|ng|gh|ke|za|ca|us|au|de|fr|in|ru|br|jp|cn)\b/i
const SOCIAL_HANDLE_PATTERN = /(?:^|[\s([{,;:])@([a-z0-9][a-z0-9_.]*[_.][a-z0-9_.]*)(?![a-z0-9_/])/i
const SOCIAL_PREFIX_PATTERN =
  /\b(?:add|follow|dm|message|text|call|find|contact)\s+me\b|\bmy\s+(?:number|email|handle|username|whatsapp|telegram|instagram|snap|discord|signal)\b|\b(?:whatsapp|telegram|signal|snapchat|instagram|insta|tiktok|discord|skype)\s+(?:me|number|handle)\b|\b(?:on|via)\s+(?:whatsapp|telegram|signal|snapchat|instagram|insta|tiktok|discord|skype)\b/i
const SPELLED_DIGIT_PATTERN =
  /\b(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)(?:[\s,.-]+(?:zero|oh|one|two|three|four|five|six|seven|eight|nine)){3,}\b/i
const COMPACT_PHONE_PATTERN = /(?:^|[^\d])(\+?\d{10,15})(?:[^\d]|$)/

function hasPhoneNumber(text: string): boolean {
  const compact = text.replace(/(?<=\d)[\s().-]+(?=\d)/g, "")
  return COMPACT_PHONE_PATTERN.test(compact)
}

/**
 * Finds contact details in a message. Teen threads block any match. Adult
 * threads deliver the message with a warning.
 */
export function detectContactDetails(input: string): ContactDetailDetection {
  const text = input.normalize("NFKC")
  const kinds = new Set<ContactDetailKind>()

  if (EMAIL_PATTERN.test(text)) kinds.add("email")
  if (URL_PATTERN.test(text) || DOMAIN_PATTERN.test(text)) kinds.add("url")
  if (hasPhoneNumber(text)) kinds.add("phone")
  if (SOCIAL_HANDLE_PATTERN.test(text)) kinds.add("social_handle")
  if (SOCIAL_PREFIX_PATTERN.test(text)) kinds.add("messaging_app")
  if (SPELLED_DIGIT_PATTERN.test(text)) kinds.add("spelled_number")

  const blocked = kinds.size > 0
  return {
    blocked,
    kinds: [...kinds],
    warning: blocked ? ADULT_CONTACT_WARNING : null,
  }
}
