import crypto from "node:crypto"

export interface PayoutDetails {
  readonly country: string
  readonly currency: string
  readonly bank_code: string
  readonly bank_name: string
  readonly account_number: string
  readonly account_name: string
  readonly resolved: boolean
}

function keyBytes(key: string): Buffer {
  if (!key.trim()) {
    throw new Error("PAYOUT_ENCRYPTION_KEY is not configured.")
  }
  return crypto.createHash("sha256").update(key).digest()
}

export function encryptPayoutDetails(details: PayoutDetails, key: string): string {
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv("aes-256-gcm", keyBytes(key), iv)
  const encrypted = Buffer.concat([
    cipher.update(Buffer.from(JSON.stringify(details), "utf8")),
    cipher.final(),
  ])
  const tag = cipher.getAuthTag()
  return `v1:${iv.toString("base64url")}:${tag.toString("base64url")}:${encrypted.toString("base64url")}`
}

export function decryptPayoutDetails(payload: string, key: string): PayoutDetails {
  const parts = payload.split(":")
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Invalid payout details payload.")
  }
  const [, ivPart, tagPart, encryptedPart] = parts
  if (!ivPart || !tagPart || !encryptedPart) {
    throw new Error("Invalid payout details payload.")
  }
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    keyBytes(key),
    Buffer.from(ivPart, "base64url"),
  )
  decipher.setAuthTag(Buffer.from(tagPart, "base64url"))
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(encryptedPart, "base64url")),
    decipher.final(),
  ])
  return JSON.parse(decrypted.toString("utf8")) as PayoutDetails
}

export function maskAccountNumber(accountNumber: string): string {
  const compact = accountNumber.replace(/\s+/g, "")
  const lastFour = compact.slice(-4)
  return lastFour.length === 0 ? "****" : `•••• ${lastFour}`
}

export function maskedPayoutDetails(details: PayoutDetails) {
  return {
    country: details.country,
    currency: details.currency,
    bank_code: details.bank_code,
    bank_name: details.bank_name,
    account_name: details.account_name,
    account_number_masked: maskAccountNumber(details.account_number),
    resolved: details.resolved,
  }
}
