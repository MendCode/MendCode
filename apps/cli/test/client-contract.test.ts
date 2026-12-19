import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import path from "node:path"
import { CLIENT_CONTRACT_ROUTES, CLIENT_CONTRACT_VERSION, clientContract } from "../src/client-contract"
import { loadHttpApi } from "../src/generate-httpapi"

const committed = path.join(import.meta.dir, "../../../docs/client-contract.openapi.json")

test("every contract route exists in the HTTP API, and the committed document is what the code generates", async () => {
  const generated = await loadHttpApi({ contract: true })
  expect(Object.keys(generated.paths as object)).toEqual(Object.keys(CLIENT_CONTRACT_ROUTES))
  expect((generated.info as { version: string }).version).toBe(CLIENT_CONTRACT_VERSION)
  expect(JSON.parse(readFileSync(committed, "utf8"))).toEqual(JSON.parse(JSON.stringify(generated)))
}, 30_000)

test("a route that left the HTTP API is an error, not a silent gap", () => {
  expect(() => clientContract({ openapi: "3.1.0", paths: {} })).toThrow("[CONTRACT]: /global/health")
  expect(() => clientContract({ openapi: "3.1.0", paths: { ...Object.fromEntries(Object.keys(CLIENT_CONTRACT_ROUTES).map((route) => [route, {}])) } })).toThrow("[CONTRACT]: GET /global/health")
})
