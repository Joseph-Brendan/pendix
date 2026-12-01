import crypto from "node:crypto"
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

export interface StoredMentorDocument {
  readonly bytes: Buffer
  readonly contentType: string
}

export interface MentorDocumentStore {
  put(key: string, bytes: Buffer, contentType: string): Promise<void>
  get(key: string): Promise<StoredMentorDocument | undefined>
}

export interface FakeMentorDocumentStore extends MentorDocumentStore {
  readonly documents: Map<string, StoredMentorDocument>
}

function safeKey(key: string): string {
  const base = path.basename(key)
  if (!/^[a-zA-Z0-9._-]+$/.test(base)) {
    throw new Error("Invalid mentor document key.")
  }
  return base
}

export function createLocalMentorDocumentStore(rootDir?: string): MentorDocumentStore {
  const root = rootDir ?? process.env.STORAGE_LOCAL_DIR ?? path.join(os.homedir(), ".pendix", "private", "mentor-documents")

  async function ensureRoot() {
    await mkdir(root, { recursive: true, mode: 0o700 })
    await chmod(root, 0o700)
  }

  return {
    async put(key, bytes, contentType) {
      await ensureRoot()
      const filePath = path.join(root, safeKey(key))
      await writeFile(filePath, bytes, { mode: 0o600 })
      await chmod(filePath, 0o600)
      await writeFile(`${filePath}.content-type`, contentType, { mode: 0o600 })
      await chmod(`${filePath}.content-type`, 0o600)
    },
    async get(key) {
      await ensureRoot()
      const filePath = path.join(root, safeKey(key))
      try {
        const [bytes, contentType] = await Promise.all([
          readFile(filePath),
          readFile(`${filePath}.content-type`, "utf8"),
        ])
        return { bytes, contentType: contentType.trim() || "application/octet-stream" }
      } catch {
        return undefined
      }
    },
  }
}

export function createFakeMentorDocumentStore(): FakeMentorDocumentStore {
  const documents = new Map<string, StoredMentorDocument>()
  return {
    documents,
    async put(key, bytes, contentType) {
      documents.set(key, { bytes: Buffer.from(bytes), contentType })
    },
    async get(key) {
      return documents.get(key)
    },
  }
}

export function mentorDocumentKey(contentType: string): string {
  const extension =
    contentType === "application/pdf"
      ? "pdf"
      : contentType === "image/png"
        ? "png"
        : contentType === "image/webp"
          ? "webp"
          : "jpg"
  return `${crypto.randomUUID()}.${extension}`
}
