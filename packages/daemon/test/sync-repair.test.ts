import { expect, test } from "bun:test"
import type { SessionId } from "@mendcode/protocol"
import { releaseCopiedChildren } from "../src/sync/repair"

const id = (value: string) => value as unknown as SessionId

test("repair forgets the sub-agents it deleted and keeps the ownership of one whose deletion was refused", () => {
  const forgotten: string[] = []
  const kept = releaseCopiedChildren({
    children: [id("ses_done"), id("ses_busy"), id("ses_local")],
    isCopy: (kid) => String(kid) !== "ses_local",
    deleteSession: (kid) => String(kid) !== "ses_busy",
    forget: (kid) => void forgotten.push(kid),
  })
  expect(forgotten).toEqual(["ses_done"])
  expect(kept).toEqual([id("ses_busy")])
})
