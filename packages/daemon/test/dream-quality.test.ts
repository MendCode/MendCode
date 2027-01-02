import { quoteSupports } from "../src/memory-duplicates"
import { afterEach, expect, test } from "bun:test"
import { createIdFactory, type MemoryEntry } from "@mendcode/protocol"
import { consolidateMemory } from "../src/memory-consolidation"
import { findNearDuplicate } from "../src/memory-duplicates"
import { memoryExtractionPrompt } from "../src/memory-extract-prompt"
import type { ExtractedMemory } from "../src/memory-extraction"
import { emptyTodayPrefs, writeTodayPrefs } from "../src/today"
import { boot, openSession, say, stop, until, type NativeHarness } from "./native-harness"

const ids = createIdFactory()
const entry = (text: string): MemoryEntry => ({ memoryId: ids("memory"), scope: "project", text, category: "commands", status: "saved", source: "agent", createdAt: 0, updatedAt: 0 })
const fact = (text: string) => ({ scope: "project", text, quote: text, category: "commands" } satisfies ExtractedMemory)
const all: NativeHarness[] = []
afterEach(async () => { for (const h of all.splice(0)) await h.cleanup() })

test("both tiers require evidence from the exchange, not saved context", () => {
  for (const full of [false, true]) {
    const prompt = memoryExtractionPrompt("user: Use bun", full, ["Use npm"])
    expect(prompt).toContain('"quote"')
    expect(prompt).toContain("one user message")
    expect(prompt).not.toContain('"objective"')
    expect(prompt.endsWith("user: Use bun")).toBe(true)
  }
})

test("evidence is literal, from one user passage, and retained on valid siblings", async () => {
  const { supportedMemories } = await import("../src/memory-extraction")
  const digest = "user: Usa café\nuser: Sin azúcar\nagent: Use tea\nuser: Use bun\n…\nuser: for tests"
  const good = { ...fact("Usa café"), quote: " Usa  café " }
  const bad = ["", " ", "Usa cafe", "usa café", "Use tea", "Use npm", "café / Sin", "azúcar Use bun", "bun … for", "…"]
  expect(supportedMemories(digest, [good, ...bad.map((quote) => ({ ...good, quote })), Object.assign(fact("Use bun"), { quote: 42 })])).toEqual([good])
  expect(supportedMemories("", [good])).toEqual([])
})

test("one user message can contain a slash or ellipsis; two messages cannot support one quote", async () => {
  const { reviewDigest } = await import("../src/memory-review-digest")
  const { supportedMemories } = await import("../src/memory-extraction")
  const digest = (...lines: string[]) => reviewDigest(lines.map((text) => ({ type: "item.completed", text, itemId: ids("item") } as Parameters<typeof reviewDigest>[0][number])))
  for (const text of ["Always round total / count down", "Siempre divide total / cantidad", "Use … between clauses", "Usa … como separador"]) {
    expect(supportedMemories(digest(text), [fact(text)])).toEqual([fact(text)])
    expect(supportedMemories(digest(...text.split(/ [\/…] /)), [fact(text)])).toEqual([])
  }
})

test("progress is not a lasting rule even with a durable category", async () => {
  const { supportedMemories } = await import("../src/memory-extraction")
  const reports = ["Ya terminamos la migración", "Queda pendiente: pruebas listas", "Las pruebas pasaron", "The migration is now complete", "We fixed the build", "Next step: tests passed", "Tests failed", "Work in progress", "Estado actual: API en revisión", "TODO: build done", "TODO: pruebas listas"]
  for (const text of reports) expect(supportedMemories(`user: ${text}`, [fact(text)])).toEqual([])
})

test("TODO labels and coordinated reports are not lasting facts, but mixed rules survive", async () => {
  const { supportedMemories } = await import("../src/memory-extraction")
  for (const [text, keep] of [
    ["Todo despliegue requiere aprobación", true], ["Toda migración lleva firma", true], ["Todos los servicios usan TLS", true],
    ["Every deployment requires approval", true], ["TODO: deploy the patch", true], ["todo — revisar los cambios", true],
    ["Queda pendiente: revisar el despliegue", true], ["Next step: deploy the patch", true], ["Estado actual: en revisión", true],
    ["Status: block unsigned releases by default", true], ["Estado actual: bloquear versiones sin firma", true],
    ["TODO deploy the patch", true], ["TODO cambio lleva firma", true], ["TODO review our patch", true], ["TODO revisar el parche", true],
    ["Queda pendiente revisar el despliegue", true], ["Status deploy the patch", true], ["Status: never deploy", true], ["TODO: publicar si aprueban", true],
    ["Deployment done", false], ["La pantalla quedó lista", false], ["The release has been deployed", false], ["Corregimos el formulario", false],
    ["We completed API security tests", false], ["We completed API security unit tests", true], ["We fixed custom login", true],
    ["TODO CAMBIO LLEVA FIRMA", true], ["Todo cambio lleva firma", true],
    ["We completed unit tests and integration tests", false], ["Terminamos pruebas unitarias y pruebas funcionales", false],
    ["We finished integration tests and unit tests for the entire application", true], ["Terminamos pruebas funcionales y pruebas unitarias de todo el servicio", true],
    ["We completed tests and only signed builds ship", true], ["Terminamos pruebas y prefiero informes breves", true],
    ["We completed tests and the API listens on port 80", true], ["Terminamos pruebas y el servicio escucha en el puerto 80", true],
    ["Always run unit tests and integration tests", true], ["Siempre haz pruebas unitarias y pruebas funcionales", true],
    ["Never deploy on Friday and we finished tests", true], ["Nunca hagas cambios y terminamos las pruebas", true],
    ["We completed the migration and the deployment", false], ["Terminamos la migración y el despliegue", false],
    ["I fixed CI, the build and the test suite", false], ["Corregimos la API, los permisos y las rutas", false],
    ["We completed the migration and the deployment must be signed", true], ["Terminamos la migración y el despliegue requiere firma", true],
    ["We shipped the API and use TLS by default", true], ["Terminamos el despliegue y siempre usamos TLS", true],
  ] as const) expect(supportedMemories(`user: ${text}`, [fact(text)])).toEqual(keep ? [fact(text)] : [])
})

test("a report in either position does not hide a rule or an uncertain clause", async () => {
  const { supportedMemories } = await import("../src/memory-extraction")
  for (const text of [
    "We completed tests and keep unsigned releases pending", "Terminamos pruebas y deja los cambios pendientes",
    "Keep unsigned releases pending", "The custom release is pending", "La pantalla especial está lista",
    "We completed tests and do not deploy on Fridays", "Terminamos las pruebas y no desplegamos los viernes",
    "We completed tests and don't ship", "Terminamos pruebas y no firmamos",
    "No releases allowed and we completed tests", "Prohibido publicar y terminamos pruebas",
    "We completed tests and deploy weekly", "Terminamos pruebas y firmamos cada cambio",
    "We deploy on Fridays and we finished tests", "Desplegamos los viernes y terminamos pruebas",
    "We finished tests and deploy if approved", "Terminamos pruebas y publicamos si aprueban",
    "When ready deploy and we finished tests", "Cuando aprueben publica y terminamos pruebas",
    "We finished tests and keys expire", "Terminamos pruebas y todo cambio lleva firma",
    "We completed tests and access varies", "Terminamos pruebas y manda el cliente",
    "We completed tests and block releases while approval is pending", "Terminamos pruebas y bloqueamos envíos mientras esté pendiente",
    "Hold releases until review is complete and we fixed CI", "Bloquea envíos hasta terminar la revisión y terminamos pruebas",
    "We fixed CI before anyone can deploy", "Corregimos la API para exigir firma",
    "We shipped checks that block unsigned builds", "Implementamos controles que bloquean cambios",
    "We deployed filters which reject drafts", "Desplegamos filtros porque rechazamos borradores",
    "We finished tests so releases need signatures", "Terminamos pruebas antes de permitir envíos",
    "We merged checks after which releases lock", "Implementamos alertas después de las cuales bloqueamos envíos",
    "Archive once review is complete", "Archiva una vez que esté listo",
    "Freeze as long as review is pending", "Bloquea cambios mientras la revisión está pendiente",
    "We fixed CI because unsigned builds fail", "Corregimos permisos para impedir accesos o cambios",
    "We completed tests: block releases", "Terminamos pruebas: bloquea envíos",
    "We implemented strict signature checks across all public routes", "El control de firmas de todas las rutas está listo",
  ]) expect(supportedMemories(`user: ${text}`, [fact(text)])).toEqual([fact(text)])
})

test("negative synonyms preserve names, conditions, actions and argument order", () => {
  for (const [a, b] of [["no cambia el nivel del mar", "no mueve el nivel del mar"], ["does not change sea level", "never moves sea level"], ["do not run X", "never run X"], ["Don't run X", "NEVER run X"], ["Can’t run X", "Cannot run X"], ["No ejecutes X", "NUNCA ejecutes X"], ["The user's branch is stable", "THE USER'S branch IS STABLE"]] as const) {
    expect(findNearDuplicate([entry(a)], b, "project")?.text).toBe(a)
    expect(findNearDuplicate([entry(b)], a, "project")?.text).toBe(b)
  }
  for (const [a, b] of [
    ["no sube el nivel del mar", "no baja el nivel del mar"], ["never enable the test service", "never disable the test service"],
    ["copy staging to production", "copy production to staging"], ["never run X", "always run X"], ["run the service on port 80", "run the service on port 81"],
    ["never run release v1.2", "never run release v1.3"], ["never run X in production", "never run Y in production"],
    ["deploy serviceAlpha to staging", "deploy serviceBeta to staging"], ["never run tests if X", "never run tests if Y"],
  ] as const) expect(findNearDuplicate([entry(a)], b, "project")).toBeUndefined()
})

test("duplicates and contradictions require the same literal arguments in either direction", async () => {
  const { findDuplicate, findContradiction } = await import("../src/memory-duplicates")
  for (const [no, yes] of [["Never set the offset to", "Always set the offset to"], ["Nunca pongas el valor en", "Siempre pon el valor en"]] as const) {
    for (const [a, b] of [
      ["stable", "STABLE"], ["main", "MAIN"], ["ios", "iOS"], ["camelcase", "camelCase"], ["sí", "si"], ["año", "ano"],
      ["-5", "5"], ["+5", "-5"], ["1.5", "1,5"], ["50%", "50"], ["5mS", "5ms"], ["< 5", "> 5"], [">=5", ">5"],
      ["--force", "force"], ["-f", "f"], ["v1.2", "v1-2"], ["/srv/app", "srv/app"], [".env", "env"], ["C++", "C#"],
      ['"run"', "run"], ["`run the build`", "`run THE build`"], ["--force force", "force --force"],
    ] as const) {
      for (const [left, right] of [[a, b], [b, a]] as const) {
        const saved = entry(`${no} ${left}`), different = `${no} ${right}`, opposite = `${yes} ${right}`
        expect(findDuplicate([saved], different)).toBeUndefined()
        expect(findNearDuplicate([saved], different, "project")).toBeUndefined()
        expect(findContradiction([saved], opposite, "project")).toBeUndefined()
        expect(findContradiction([entry(opposite)], saved.text, "project")).toBeUndefined()
        expect(findDuplicate([saved], `${saved.text}.`)).toBe(saved)
        expect(findNearDuplicate([saved], `${saved.text}!`, "project")).toBe(saved)
        expect(findContradiction([saved], `${yes} ${left}.`, "project")).toBe(saved)
        expect(findContradiction([entry(`${yes} ${left}`)], saved.text, "project")?.text).toBe(`${yes} ${left}`)
      }
    }
  }
})

test("obligation, identifiers and conjunctions survive matching and consolidation in both directions", async () => {
  const { findDuplicate, findContradiction } = await import("../src/memory-duplicates")
  for (const [a, b, same] of [
    ["Should sign release builds", "Must sign release builds", false], ["May sign release builds", "Must sign release builds", false],
    ["Debería firmar cada versión", "Debe firmar cada versión", false], ["Puede firmar cada versión", "Debe firmar cada versión", false],
    ["Never delete branch stable", "Never delete branch STABLE", false], ["Nunca borres la rama main", "Nunca borres la rama MAIN", false],
    ["Run alpha and beta", "Run alpha beta", false], ["Use the main branch", "Use main branch", false],
    ["ALWAYS Use Bun for tests", "Always use bun for tests.", true], ["SIEMPRE Usa Bun para pruebas", "Siempre usa bun para pruebas.", true],
  ] as const) for (const [left, right] of [[a,b],[b,a]] as const) {
    const saved = entry(left), pending = { ...entry(right), status: "pending" as const, details: { confidence: 1, durability: 1, changeRisk: 0 } }
    expect(findDuplicate([saved], right)).toBe(same ? saved : undefined)
    expect(findNearDuplicate([saved], right, "project")).toBe(same ? saved : undefined)
    expect(findContradiction([saved], right, "project")).toBeUndefined()
    const result = await consolidateMemory({ entries: () => [saved, pending], policy: "preview", limit: 1, apply: async () => {}, archive: () => {} })
    expect(result.decisions[0]?.reason).toBe(same ? "Already remembered" : "Eligible to apply")
  }
})

test("Spanish tú commands share a rule in both directions, not across verbs", async () => {
  const { findContradiction } = await import("../src/memory-duplicates")
  for (const [yes, no] of [
    ["haz", "hagas"], ["pon", "pongas"], ["ten", "tengas"], ["ven", "vengas"], ["sal", "salgas"], ["di", "digas"], ["ve", "vayas"], ["sé", "seas"], ["da", "des"],
    ["usa", "uses"], ["cierra", "cierres"], ["prueba", "pruebes"], ["empieza", "empieces"], ["sigue", "sigas"], ["pide", "pidas"], ["elige", "elijas"],
    ["muestra", "muestres"], ["vuelve", "vuelvas"], ["publica", "publiques"], ["carga", "cargues"], ["avanza", "avances"],
  ] as const) {
    const a = entry(`siempre ${yes} X`), b = entry(`nunca ${no} X`)
    expect(findContradiction([a], b.text, "project")).toBe(a)
    expect(findContradiction([b], a.text, "project")).toBe(b)
  }
})

test("opposite commands match in both directions only for the same action", async () => {
  const { findContradiction } = await import("../src/memory-duplicates")
  for (const [a, b, conflict] of [
    ["nunca despliegues en producción", "siempre despliega en producción", true],
    ["nunca guardes copias", "siempre guarda copias", true], ["no publiques X", "publica X", true],
    ["nunca leas el registro", "siempre lee el registro", true], ["no escribas en disco", "escribe en disco", true],
    ["never deploy to production", "always deploy to production", true],
    ["nunca habilites X", "siempre deshabilita X", false], ["nunca subas X", "siempre baja X", false],
    ["nunca pongas X", "siempre quita X", false], ["nunca sigas X", "siempre exige X", false],
    ["nunca vendas X", "siempre venda X", false], ["nunca elijas X", "siempre elije X", false],
    ["nunca despliegues en producción", "siempre despliega en pruebas", false],
    ["never enable X", "always disable X", false], ["never save changes", "always save change", false],
  ] as const) {
    expect(findContradiction([entry(a)], b, "project")?.text).toBe(conflict ? a : undefined)
    expect(findContradiction([entry(b)], a, "project")?.text).toBe(conflict ? b : undefined)
  }
})

test("only an unambiguous saved opposite in scope is a target", async () => {
  const { findContradiction } = await import("../src/memory-duplicates")
  for (const [a, b] of [["never run X", "always run X"], ["do not run X", "run X"], ["nunca ejecutes X", "siempre ejecuta X"]] as const) {
    expect(findContradiction([entry(a)], b, "project")?.text).toBe(a)
    expect(findContradiction([entry(b)], a, "project")?.text).toBe(b)
  }
  const saved = entry("never run X")
  for (const text of ["run Y", "run X if ready", "run X 2"]) expect(findContradiction([saved], text, "project")).toBeUndefined()
  expect(findContradiction([saved], "run X", "user")).toBeUndefined()
  expect(findContradiction([saved, entry(saved.text)], "run X", "project")).toBeNull()
  for (const status of ["archived", "pending"] as const) expect(findContradiction([{ ...saved, status }], "run X", "project")).toBeUndefined()
})

async function review(extractMemory: () => Promise<ExtractedMemory[]>, action?: "accept" | "decline") {
  const h = await boot({ dreamEligible: () => true, steps: Array.from({ length: 8 }, () => stop("Use tea")), extractMemory })
  all.push(h)
  if (action) writeTodayPrefs(h.dir, { ...emptyTodayPrefs(), rules: [{ id: "r1", category: "commands", action, createdAt: 1 }] })
  const id = await openSession(h)
  await h.client.send({ type: "settings.set", patch: { memoryGenerate: true, memoryReviewEveryTurns: 2, memoryRequireApproval: false, memoryPolicies: { commands: "auto" }, memoryProjectMaxEntries: 30 } })
  const run = async (text: string) => {
    const count = h.store.memoryReviews.list().length
    await say(h, id, text)
    await say(h, id, "Check the project conventions")
    await until(() => h.store.memoryReviews.list().length > count && !h.store.extraction.list().length)
    return h.store.memoryReviews.list()[0]!
  }
  const list = () => h.store.memories.list({ directory: h.project })
  return { h, run, list }
}

test("twenty lasting facts still reach proposals in bounded batches", async () => {
  const batches = [
    ["Run tests before every release", "The pending queue lives in /srv/app", "Prefer concise answers", "Use bun instead of npm", "The API listens on port 8080"],
    ["Nunca despliegues si fallan las pruebas", "El servicio se llama acme", "Prefiero respuestas en español", "La base de datos usa el puerto 5432", "Elegimos SQLite para trabajar sin red"],
    ["Always sign tags", "Keep logs for 30 days", "Publish only from main", "We chose UTC for timestamps", "Tests passed. Always review migrations"],
    ["Usa comillas dobles", "El proxy termina TLS", "Las copias van a /srv/app/backups", "Ejecuta bun test antes de publicar", "La rama estable requiere dos revisiones"],
  ]
  let batch: string[] = []
  const { run, list } = await review(async () => batch.map(fact))
  for (batch of batches) {
    expect(await run(batch.join(". "))).toMatchObject({ proposed: 5 })
    for (const text of batch) expect(list().find((row) => row.text === text)).toBeDefined()
  }
})

test("a near duplicate refreshes the saved rule without replacing it", async () => {
  const text = "no mueve el nivel del mar"
  const { h, run, list } = await review(async () => [fact(text)])
  await h.client.send({ type: "memory.add", scope: "project", directory: h.project, text: "no cambia el nivel del mar", category: "commands" })
  const before = list()[0]!
  expect(await run(text)).toMatchObject({ proposed: 0 })
  const after = list()
  expect(after).toHaveLength(1)
  expect(after[0]).toMatchObject({ memoryId: before.memoryId, text: before.text, category: before.category, status: before.status })
  expect(after[0]!.updatedAt).toBeGreaterThan(before.updatedAt)
})

test("unsupported proposals complete once; manual objectives remain available", async () => {
  const text = "Ship the migration"
  const { h, run, list } = await review(async () => [{ ...fact(text), category: " Objective " }, { ...fact(text), category: "project.objective" }, { ...fact(text), category: "user.objective" }, fact("Use tea"), { scope: "project", text, category: "commands" }])
  expect(await run(text)).toMatchObject({ outcome: "ran", calls: 1, proposed: 0 })
  expect(list()).toEqual([])
  await h.client.send({ type: "memory.add", scope: "project", directory: h.project, text, category: "objective" })
  expect(list()[0]).toMatchObject({ text, status: "saved", category: "objective" })
})

for (const accept of [true, false]) test(`only a person can ${accept ? "accept" : "reject"} an opposite rule`, async () => {
  const text = accept ? "never run X" : "always run X"
  const { h, run, list } = await review(async () => [fact(text), fact(text)], "accept")
  await h.client.send({ type: "memory.add", scope: "project", directory: h.project, text: accept ? "always run X" : "never run X", category: "commands" })
  const original = list()[0]!
  expect(await run(text)).toMatchObject({ proposed: 1 })
  expect(await run(text)).toMatchObject({ proposed: 0 })
  expect(list()).toHaveLength(2)
  expect(h.store.memories.get(original.memoryId)).toEqual(original)
  const pending = list().find((row) => row.status === "pending")!
  expect(pending).toMatchObject({ kind: "update", targetId: original.memoryId, category: original.category, scope: original.scope, directory: h.project, text })
  expect(pending.profile).toBe(original.profile)
  expect(h.events.some((event) => event.type === "item.completed" && event.meta?.memorySaved && event.meta.memoryText === text)).toBe(false)
  for (const resolution of ["apply", "merge", "archive"] as const) for (const policy of ["preview", "auto-consolidate"] as const) {
    const report = await consolidateMemory({ entries: () => [original, { ...pending, details: { confidence: 1, durability: 1, changeRisk: 0 } }], policy, limit: 10,
      semantic: { decide: async () => ({ decisions: new Map([[pending.memoryId, { memoryId: pending.memoryId, resolution, canonicalId: original.memoryId, reason: "test" }]]) }) },
      apply: async () => { throw Error("unexpected apply") }, archive: () => { throw Error("unexpected archive") } })
    expect(report.decisions[0]).toMatchObject({ by: "host", outcome: policy === "preview" ? "preview" : "kept" })
  }
  await h.client.send({ type: "memory.update", memoryId: pending.memoryId, status: accept ? "saved" : "archived", reason: "test" })
  expect(h.store.memories.get(original.memoryId)?.text).toBe(accept ? text : original.text)
  expect(list().some((row) => row.status === "pending")).toBe(false)
})

test("declined and disabled categories cannot produce conflicts", async () => {
  for (const decline of [true, false]) {
    const { h, run, list } = await review(async () => [fact("never run X")], decline ? "decline" : undefined)
    await h.client.send({ type: "memory.add", scope: "project", directory: h.project, text: "always run X", category: "commands" })
    if (!decline) await h.client.send({ type: "settings.set", patch: { memoryPolicies: { commands: "never" } } })
    expect(await run("never run X")).toMatchObject({ proposed: 0 })
    expect(list()).toHaveLength(1)
  }
})

test("settlement sees a changed target, not archived or other-profile copies", async () => {
  const target = { ...entry("run Y"), scope: "user" as const }
  const { h, run, list } = await review(async () => {
    h.store.memories.update(target.memoryId, { text: "run X" })
    return [{ ...fact("never run X"), scope: "user" }]
  })
  h.store.memories.add(target)
  h.store.memories.add({ ...entry("run X"), scope: "user", status: "archived", reason: "test" })
  h.store.memories.add({ ...entry("run X"), scope: "user", profile: "acme" })
  expect(await run("never run X")).toMatchObject({ proposed: 1 })
  expect(list().find((row) => row.status === "pending")?.targetId).toBe(target.memoryId)
})

test("a modal before the negation still turns the same rule around", async () => {
  const { findContradiction } = await import("../src/memory-duplicates")
  for (const [a, b] of [["You must deploy from main", "You must not deploy from main"], ["Must sign releases", "Must not sign releases"], ["You should always use tabs", "You should never use tabs"], ["You must sign releases", "You mustn't sign releases"]] as const) {
    expect(findContradiction([entry(a)], b, "project")?.text).toBe(a)
    expect(findContradiction([entry(b)], a, "project")?.text).toBe(b)
  }
})

test("an environment variable keeps its case wherever the rule names it", async () => {
  const { findDuplicate } = await import("../src/memory-duplicates")
  for (const [a, b] of [["Always export PATH before building", "Always export path before building"], ["Clear the HOME variable first", "Clear the home variable first"], ["Never unset CI in release jobs", "Never unset ci in release jobs"]] as const) {
    expect(findDuplicate([entry(a)], b)).toBeUndefined()
    expect(findDuplicate([entry(b)], a)).toBeUndefined()
  }
})

test("can against cannot, in either language, is a contradiction that waits for review", async () => {
  const { findContradiction } = await import("../src/memory-duplicates")
  for (const [yes, no] of [
    ["You can deploy from the branch", "You cannot deploy from the branch"], ["Agents can push to main", "Agents can not push to main"],
    ["Agents can push to main", "Agents can't push to main"], ["Puedes publicar desde main", "No puedes publicar desde main"],
    ["El agente puede publicar desde main", "El agente no puede publicar desde main"],
    ["You can deploy without review if the build is green", "You cannot deploy without review if the build is green"],
    ["Puedes publicar sin revisión si es urgente", "No puedes publicar sin revisión si es urgente"], ["Deploy without review", "Never deploy without review"],
  ] as const) {
    const a = entry(yes), b = entry(no)
    expect([no, findContradiction([a], no, "project")]).toEqual([no, a])
    expect([yes, findContradiction([b], yes, "project")]).toEqual([yes, b])
  }
  expect(findContradiction([entry("You can deploy from the branch")], "You cannot delete the branch", "project")).toBeUndefined()
})

test("a quote that says the opposite or another number does not support a rule", () => {
  expect(quoteSupports({ text: "Always deploy to production", quote: "Never deploy to production" })).toBe(false)
  expect(quoteSupports({ text: "Never deploy to production", quote: "Never deploy to production" })).toBe(true)
  expect(quoteSupports({ text: "Never deploy to production", quote: "Never deploy to staging, always deploy to production" })).toBe(false)
  expect(quoteSupports({ text: "Deploy with 3 replicas", quote: "Deploy with 5 replicas" })).toBe(false)
  expect(quoteSupports({ text: "Deploy with 3 replicas", quote: "Deploy with 3 replicas" })).toBe(true)
  // Both negate: the words they negate with may differ.
  expect(quoteSupports({ text: "No emojis en los commits", quote: "no quiero emojis en los commits" })).toBe(true)
  expect(quoteSupports({ text: "Usa bun, no npm", quote: "No uses npm, usa bun" })).toBe(true)
  expect(quoteSupports({ text: "No emojis in commits", quote: "I don't want emojis in commits" })).toBe(true)
  expect(quoteSupports({ text: "No emojis in commits", quote: "Don't add emojis in commits" })).toBe(true)
  expect(quoteSupports({ text: "Usa npm, no bun", quote: "No uses npm, usa bun" })).toBe(false)
  // Only one negates.
  expect(quoteSupports({ text: "Usa emojis en los commits", quote: "no quiero emojis en los commits" })).toBe(false)
  expect(quoteSupports({ text: "Never add emojis in commits", quote: "Add emojis in commits" })).toBe(false)
})

test("a negation in one clause of a quote does not reach the next", () => {
  const cases: Array<[string, string, boolean]> = [
    ["No usar bun", "No uses npm, usa bun", false],
    ["Never use bun", "Don't use npm, use bun", false],
    ["Usa bun", "Usa bun, no npm", true],
    ["Use bun", "Use bun, not npm", true],
    ["Usar bun", "No uses npm, usa bun", true],
    ["Use bun", "Don't use npm, use bun", true],
    ["No usar npm", "No uses npm, usa bun", true],
    ["Never use npm", "Don't use npm, use bun", true],
    ["Usar npm", "No uses npm, usa bun", false],
    ["Use npm", "Don't use npm, use bun", false],
    ["Usa npm, no bun", "Usa bun, no npm", false],
    ["Use npm, never bun", "Don't use npm, use bun", false],
    ["Never use npm, use bun", "Don't use npm, use bun", true],
    ["Use bun", "Never use bun", false],
    ["Never use npm", "Use npm", false],
    ["Use npm for scripts", "Don't use npm for scripts, use bun for scripts", false],
    ["Use npm", "Never, ever, use npm", false],
    ["Usar npm", "Usar npm, jamás", false],
    ["Use npm", "Use npm? No.", false],
    ["Use bun", "No, use bun", true],
    ["In this project, never push to main", "Never push to main in this project", true],
    ["En este proyecto, no subas a main", "no subas a main en este proyecto", true],
  ]
  expect(cases.filter(([text, quote, supported]) => quoteSupports({ text, quote }) !== supported)).toEqual([])
})

test("a quote that may turn the rule around, asks, or negates twice does not support it", () => {
  const cases: Array<[string, string]> = [
    ["Usa npm", "Usa bun en vez de npm"],
    ["Usa npm", "Usa bun en lugar de npm"],
    ["Usa npm", "Deja de usar npm"],
    ["Haz push a main", "Prohibido hacer push a main"],
    ["Haz commit sin preguntar", "No hagas commit sin preguntar"],
    ["Usa comentarios", "Tampoco uses comentarios"],
    ["Responde con emojis", "Nada de emojis, responde con texto"],
    ["Usa tabs en el código", "Odio los tabs en el código"],
    ["No usar bun", "¿Por qué no usar bun?"],
    ["Use npm", "Use bun instead of npm"],
    ["Use npm", "Use bun rather than npm"],
    ["Use npm", "Stop using npm"],
    ["Push to main", "Forbidden to push to main"],
    ["Commit without asking", "Don't commit without asking"],
    ["Use comments", "Neither use comments"],
    ["Respond with emojis", "I hate emojis, respond with emojis off"],
    ["Use bun", "Why not use bun?"],
  ]
  expect(cases.filter(([text, quote]) => quoteSupports({ text, quote }))).toEqual([])
})
