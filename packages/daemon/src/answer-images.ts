import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import type { BlobRef, Command } from "@mendcode/protocol"

type Answer = Extract<Extract<Command, { type: "request.resolve" }>["decision"], { kind: "answer" }>

const EXTENSION: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" }

/** One private folder (0700) per daemon run, in the system's temporary folder, which the system empties. */
let folder: Promise<string> | undefined

/**
 * An answer to a question is text for every engine, so an image in it travels as the path of a readable copy: `[Image #1]` becomes
 * `[Image #1: /…/a1b2.png]`, which the asking agent opens with its own read tool. Only images this client attached are copied.
 */
export async function withImagePaths(decision: Answer, deps: {
  attached: ReadonlyMap<string, { mime: string }> | undefined
  read(sha256: string): Uint8Array
  /** Why this chat takes no copy (it runs on another machine, chats are stored encrypted). */
  refusal?: string | undefined
}): Promise<{ decision: Answer } | { error: string }> {
  const { attachments, ...plain } = decision
  if (!attachments?.length) return { decision: plain }
  if (deps.refusal) return { error: deps.refusal }
  const named = new Map<string, string>()
  for (const { label, ref } of attachments) {
    const extension = EXTENSION[deps.attached?.get(ref.sha256)?.mime ?? ""]
    if (!extension) return { error: `${label} is no longer available: paste it again` }
    named.set(label, await copyOf(ref, extension, deps.read))
  }
  const swap = (text: string) => text.replace(/\[Image #\d{1,6}\]/g, (label) => (named.has(label) ? `${label.slice(0, -1)}: ${named.get(label)}]` : label))
  return { decision: { ...plain, text: swap(plain.text), ...(plain.answers ? { answers: plain.answers.map((each) => each.map(swap)) } : {}) } }
}

async function copyOf(ref: BlobRef, extension: string, read: (sha256: string) => Uint8Array): Promise<string> {
  folder ??= mkdtemp(path.join(tmpdir(), "mendcode-answer-"))
  folder.catch(() => { folder = undefined })
  const file = path.join(await folder, `${ref.sha256.slice(0, 16)}.${extension}`)
  await writeFile(file, read(ref.sha256), { mode: 0o600 })
  return file
}
