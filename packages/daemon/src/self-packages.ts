import { createHash } from "node:crypto"
import { existsSync, lstatSync, realpathSync } from "node:fs"
import { homedir } from "node:os"
import path from "node:path"
import { scaffoldPackage, packageFiles } from "@mendcode/extension-api/package-scaffold"
import { activationOf, activationPackages, auditPackageTree, checkPackage, createPackageRegistry, describeActivation, extensionsProblem, layerLabel, listPackages, packageCapabilities, packageContents, packageResourceIds, PackageError, readManifest, readPackageKeybindings, readActivationState, readStoredProfile, type ExtensionLayer, type PackageHost } from "@mendcode/packages"
import type { PackagePort, PackageRequest } from "@mendcode/tools"
import { hasLook, resolveActivation } from "@mendcode/protocol/wire"
import { fileClaims } from "./precedence"
import { readPackageTree } from "./package-tree"
import { packageMutation } from "./packages-tool"
import { readShellHooks } from "./shell-hooks"

/** Collisions a precedence report past its claim limit still lists. */
const MAX_LISTED_COLLISIONS = 200
function countBy<T>(items: readonly T[], key: (item: T) => string): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const item of items) counts[key(item)] = (counts[key(item)] ?? 0) + 1
  return counts
}

export function createSelfPackages(input: {
  userDir: string
  directory: string
  host: PackageHost
  local(): boolean
  trusted(): boolean
  disabled(): string[]
  disabledResources?(): string[]
  layers(): ExtensionLayer[]
  manage(command: Record<string, unknown>): Promise<Record<string, unknown>>
  catalog(command: Record<string, unknown>): Promise<Record<string, unknown>>
}): PackagePort {
  const receipts = new Map<string, string>()
  const assertLocal = () => { if (!input.local()) throw new PackageError("Profiles require a local session") }
  const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex")
  /**
   * The folder an install names instead of a configured source id (ids never hold a slash): installed like
   * `profile install <folder>`, through the same approval. npm, git and URL specs stay with `/profiles` review.
   */
  const localFolder = (sourceId: string) => {
    if (!/[/\\~]/.test(sourceId) && sourceId !== "." && sourceId !== "..") return undefined
    // One letter before the colon is a Windows drive, not a URL scheme.
    if (/^[a-z][a-z0-9+.-]+:/i.test(sourceId)) throw new PackageError("Remote profiles need manual /profiles review; chat install requires a complete local preview")
    const folder = path.resolve(input.directory, sourceId === "~" || /^~[/\\]/.test(sourceId) ? path.join(homedir(), sourceId.slice(1)) : sourceId)
    if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) throw new PackageError(`No profile folder at ${folder}`)
    return realpathSync(folder)
  }
  const folderPreview = (folder: string, name: string, scope: "user" | "project") => {
    const manifest = readManifest(folder)
    if (!("manifest" in manifest)) throw new PackageError(manifest.problem)
    if (manifest.manifest.name !== name) throw new PackageError(`${folder} holds profile ${manifest.manifest.name}, not ${name}`)
    const current = installed().find((pkg) => pkg.name === name && pkg.source === scope)
    const mismatch = extensionsProblem({ manifest: manifest.manifest, dir: folder })
    return {
      entry: { name, version: manifest.manifest.version, sourceId: "folder", location: folder, contents: packageContents(folder), remote: false },
      action: current ? "replace" as const : "install" as const,
      ...(current?.manifest ? { installedVersion: current.manifest.version } : {}),
      problems: [...(mismatch ? [mismatch] : []), ...auditPackageTree(folder, { skipSourceFiles: true })],
    }
  }
  const installed = () => listPackages({ userDir: input.userDir, directory: input.directory, disabled: input.disabled() })
  const target = (request: PackageRequest) => {
    const matches = installed().filter((pkg) => request.key ? pkg.key === request.key : pkg.name === request.name && (!request.scope || pkg.source === request.scope))
    if (matches.length !== 1) throw new PackageError("Select one installed profile by exact key")
    return matches[0]!
  }
  const registry = () => createPackageRegistry({ userDir: input.userDir, directory: input.directory, capabilities: true, host: input.host, disabled: input.disabled() })
  const draftParent = (scope: "user" | "project") => scope === "user" ? path.join(input.userDir, "package-drafts") : input.directory
  const report = async (request: PackageRequest): Promise<Record<string, unknown>> => {
    assertLocal()
    if (request.action === "list") return input.manage({ type: "profiles.list", directory: input.directory })
    if (request.action === "search") return registry().search(request.query ?? "", request.sourceId)
    const scope = request.key?.startsWith("project:") ? "project" : request.key?.startsWith("user:") ? "user" : request.scope ?? "project"
    if (["new", "install"].includes(request.action) && scope === "project" && !input.trusted()) throw new PackageError("Trust the project before changing its profiles")
    if (request.action === "new") {
      if (!request.name) throw new PackageError("Package name required")
      const directory = path.join(draftParent(scope), request.name)
      if (existsSync(directory)) throw new PackageError("Scaffold destination already exists")
      return { action: "new", scope, directory, source: "built-in profile new", version: input.host.apiVersion, capabilities: ["filesystem"], changes: { files: Object.keys(packageFiles(request.name)), enabled: false, overlays: {}, overridden: [] } }
    }
    if (request.action === "check" && !request.key && request.name) {
      const directory = path.join(draftParent(scope), request.name)
      if (existsSync(directory)) { await readPackageTree(directory); return { directory, check: checkPackage({ dir: directory, host: input.host }) } }
    }
    let pkg = request.action === "install" ? undefined : target(request)
    let preview
    if (request.action === "install") {
      if (!request.name || !request.sourceId) throw new PackageError("Install requires an exact name and a configured sourceId or a local folder")
      const folder = localFolder(request.sourceId)
      preview = folder ? folderPreview(folder, request.name, scope) : registry().preview(request.name, request.sourceId, scope)
      if (preview.entry.remote) throw new PackageError("Remote profiles need manual /profiles review; chat install requires a complete local preview")
      if (preview.problems.length) throw new PackageError(preview.problems.join("; "))
      if (preview.action === "replace" && !request.replace) throw new PackageError("Replacement requires replace=true")
      const manifest = readManifest(preview.entry.location)
      if (!("manifest" in manifest)) throw new PackageError("Invalid profile manifest")
      pkg = { key: `${scope}:${preview.entry.name}`, name: preview.entry.name, source: scope, dir: preview.entry.location, manifest: manifest.manifest, contents: { ...preview.entry.contents, extensions: preview.entry.contents.extensions ?? 0, agents: preview.entry.contents.agents ?? 0 }, enabled: true }
    }
    if (!pkg) throw new PackageError("Profile target required")
    if (packageMutation(request.action) && pkg.source === "project" && !input.trusted()) throw new PackageError("Trust the project before changing its profiles")
    const { fingerprint, summary: tree } = await readPackageTree(pkg.dir)
    const check = checkPackage({ dir: pkg.dir, host: input.host })
    if (request.action === "check") return { key: pkg.key, check }
    if (["enable", "switch-look", "install"].includes(request.action) && !check.ok) throw new PackageError(check.errors.join("; "))
    const activation = activationOf(pkg)
    if (request.action === "switch-look" && (!activation || !hasLook(activation))) throw new PackageError("Profile does not declare a look")
    const layers = input.layers().filter((layer) => layer.dir === pkg.dir || layer.source !== pkg.source || layer.pkg !== pkg.name)
    if (!layers.some((layer) => layer.dir === pkg.dir)) {
      const ownIndex = layers.findIndex((layer) => layer.source === pkg.source && (!layer.pkg && !layer.foreign || layer.pkg && layer.pkg.localeCompare(pkg.name) > 0))
      const off = (input.disabledResources?.() ?? []).filter((entry) => entry.startsWith(`${pkg.key}/`)).map((entry) => entry.slice(pkg.key.length + 1))
      layers.splice(ownIndex < 0 ? layers.length : ownIndex, 0, { dir: pkg.dir, source: pkg.source, pkg: pkg.name, off })
    }
    const claims = await fileClaims({ layers, directory: input.directory, userDir: input.userDir, projectTrusted: input.trusted() })
    const overridden = claims.claims.filter((claim) => claims.claims.some((other) => other.surface === claim.surface && other.name === claim.name && other.rank !== claim.rank))
    // Past the claim limit the report keeps only the collisions it found, capped, and the claims counted per surface.
    const precedence = claims.truncated ? { layers: claims.layers, truncated: true, claims: overridden.slice(0, MAX_LISTED_COLLISIONS), claimsPerSurface: countBy(claims.claims, (claim) => claim.surface) } : claims
    const ownLayer = layers.find((layer) => layer.dir === pkg.dir)!
    const ownClaims = claims.claims.filter((claim) => claim.layer === layerLabel(ownLayer))
    const capabilities = packageCapabilities(pkg.dir)
    const keybindings = activation?.keybindings ? readPackageKeybindings(pkg.dir, activation.keybindings) : undefined
    const currentLook = describeActivation({ userDir: input.userDir, directory: input.directory, disabled: input.disabled(), projectTrusted: input.trusted() })
    const enabled = request.action !== "disable" && request.action !== "remove"
    const state = { user: readActivationState({ ...input, scope: "user" }), project: readActivationState({ ...input, scope: "project" }) }
    if (enabled && activation && hasLook(activation)) {
      const owner = currentLook.owners[pkg.source]
      if (owner && owner !== pkg.key && request.action !== "switch-look" && request.action !== "info") throw new PackageError(`${owner} owns the look; use switch-look`)
      state[pkg.source] = { ...state[pkg.source], look: pkg.key }
    }
    const active = activationPackages({ ...input, disabled: input.disabled() }).filter((entry) => entry.key !== pkg.key)
    if (enabled && activation) active.push({ key: pkg.key, scope: pkg.source, activation, ...(keybindings ? { keybindings } : {}), info: pkg })
    active.sort((first, second) => first.scope.localeCompare(second.scope) * -1 || first.info.name.localeCompare(second.info.name))
    const nextLook = resolveActivation({ packages: active, state, projectTrusted: input.trusted(), base: readStoredProfile(input.userDir), panel: () => undefined })
    const overlayKeys = [...new Set([...Object.keys(currentLook.overlay), ...Object.keys(nextLook.overlay)])].filter((key) => JSON.stringify(currentLook.overlay[key]) !== JSON.stringify(nextLook.overlay[key]))
    const source = preview?.entry ?? ("install" in pkg ? pkg.install : undefined) ?? pkg.dir
    // What the card shows first, whatever the profile's size; the approval binds to the fingerprint, so any byte changed after it voids it.
    const summary = {
      action: request.action, name: pkg.name, version: pkg.manifest?.version, ...(preview?.installedVersion ? { replaces: preview.installedVersion } : {}),
      from: typeof source === "string" ? source : preview?.entry.location ?? pkg.dir, to: pkg.key,
      files: tree.files, tools: pkg.contents.tools, hooks: readShellHooks([ownLayer]).hooks.length, servers: ownClaims.filter((claim) => claim.surface === "mcp").length, skills: pkg.contents.skills,
      runnable: tree.runnable.length + (tree.moreRunnable ?? 0), fingerprint,
    }
    return { summary, action: request.action, key: pkg.key, scope: pkg.source, source, version: pkg.manifest?.version, fingerprint, tree, contents: pkg.contents, capabilities, ...(capabilities.complete ? {} : { capabilityScan: "partial: the code scan read only part of a large profile, so the runnable list in tree names what can run or configure something (moreRunnable counts any the list leaves out)" }), resources: packageResourceIds(pkg.dir), precedence, changes: { enabled, trash: request.action === "remove", overlays: activation ?? {}, keybindings, overridden, overlayKeys, currentLook, nextLook } }
  }
  return {
    async preview(request) {
      const value = await report(request)
      const key = JSON.stringify(request)
      receipts.clear()
      receipts.set(key, digest(value))
      return JSON.stringify(value)
    },
    async run(request) {
      const value = await report(request)
      if (!packageMutation(request.action)) return value
      const key = JSON.stringify(request), receipt = receipts.get(key)
      receipts.delete(key)
      if (!receipt || receipt !== digest(value)) throw new PackageError("Profile or settings changed; request a new approval")
      assertLocal()
      const scope = value.scope as "user" | "project"
      if (request.action === "new") {
        const result = scaffoldPackage({ name: request.name!, parent: draftParent(scope) })
        if (!result.ok) throw new PackageError(result.message)
        return { ...result }
      }
      const folder = request.action === "install" ? localFolder(request.sourceId!) : undefined
      if (folder) return input.manage({ type: "profiles.install", directory: input.directory, source: folder, scope, ...(request.replace ? { replace: true } : {}) })
      if (request.action === "install") return input.catalog({ type: "profiles.install-catalog", directory: input.directory, name: request.name, sourceId: request.sourceId, scope, replace: request.replace })
      if (request.action === "remove") return input.manage({ type: "profiles.remove", directory: input.directory, name: target(request).name, scope })
      return input.manage({ type: "profiles.enable", directory: input.directory, key: value.key, enabled: request.action !== "disable", switch: request.action === "switch-look" })
    },
  }
}
