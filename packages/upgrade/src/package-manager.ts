import { DEFAULT_PROGRAM_NAME as PACKAGE } from "@mendcode/program"

/** A package manager that owns an installed program: its name and the command that updates the program instead of `upgrade`. */
export type PackageManager = { id: "npm" | "homebrew" | "scoop" | "winget" | "nix" | "system"; name: string; update: string }

/**
 * Where each package manager puts the program (as `/`-separated, lower-cased paths). A program found there is replaced by that
 * manager's own update: `upgrade` writing over it would leave the manager's records describing a file that is no longer theirs.
 * The package is always called `mendcode`, whatever name a renamed copy runs under.
 */
const OWNERS: ReadonlyArray<{ match: RegExp } & PackageManager> = [
  { match: /\/node_modules\//, id: "npm", name: "npm", update: `npm install -g ${PACKAGE}@latest (or the pnpm, bun or yarn global command it was installed with)` },
  { match: /\/cellar\/[^/]+\/|\/\.linuxbrew\//, id: "homebrew", name: "Homebrew", update: `brew upgrade ${PACKAGE}` },
  { match: /\/scoop\/(apps|shims)\//, id: "scoop", name: "Scoop", update: `scoop update ${PACKAGE}` },
  { match: /\/microsoft\/winget\/(packages|links)\//, id: "winget", name: "winget", update: "winget upgrade MendCode.MendCode" },
  { match: /^\/nix\/store\//, id: "nix", name: "Nix", update: "nix profile upgrade, or update the flake input that provides it" },
  { match: /^\/usr\/(bin|lib)\//, id: "system", name: "the system package manager", update: "your package manager (apt, dnf or pacman)" },
]

/** The package manager that owns the program at `installPath`, or undefined when it was installed by the installer or by hand. */
export function packageManagerOf(installPath: string | undefined): PackageManager | undefined {
  if (!installPath) return undefined
  const normalized = installPath.replaceAll("\\", "/").toLowerCase()
  const owner = OWNERS.find(({ match }) => match.test(normalized))
  return owner && { id: owner.id, name: owner.name, update: owner.update }
}
