import type { AcpAgentConfig } from "../../engine-acp/src/agents"

/**
 * The ACP agents bot connectors offer (experimental bots): a Hermes profile is `hermes-<profile>`, a chat with it a session on
 * the model `acp:hermes-<profile>`. A connector fills this when `bot.list` runs with the flag on, so it is empty (and the ACP
 * catalog unchanged) until then. Plain data on purpose: the daemon reads it at start, the connector module loads later.
 */
const offered = new Map<string, AcpAgentConfig>()
/** What a bot connector knows of the person behind an agent: shown instead of the agent's id, and the model that bot really runs. */
export type ConnectorBot = { name: string; origin: string; model?: string }
const described = new Map<string, ConnectorBot>()
export const connectorBot = (agent: string): ConnectorBot | undefined => described.get(agent)

export const connectorAgents = (): Readonly<Record<string, AcpAgentConfig>> => Object.fromEntries(offered)

/** Replaces what one connector offers; `prefix` names its agents (`hermes-`), so another connector's stay. */
export function offerConnectorAgents(prefix: string, agents: Readonly<Record<string, AcpAgentConfig>>, bots: Readonly<Record<string, ConnectorBot>> = {}): void {
  for (const name of [...offered.keys()]) if (name.startsWith(prefix)) { offered.delete(name); described.delete(name) }
  for (const [name, config] of Object.entries(agents)) offered.set(name, config)
  for (const [name, bot] of Object.entries(bots)) described.set(name, bot)
}

/** The Hermes connector as `bot.list` sees it: its module is imported by the first `list()`, which only runs with the flag on. */
export function lazyHermesConnector(options: { dir: string; /** Every ACP agent there is, the user's own (`acp-agents.json`) among them. */ agents?(): Readonly<Record<string, AcpAgentConfig>> }): import("./bot-service").BotConnector {
  type Connector = import("./bot-service").BotConnector
  let loaded: Promise<Connector> | undefined
  let ready: Connector | undefined
  const load = () => (loaded ??= import("./bot-hermes").then((module) => ready = module.hermesConnector(options)))
  return {
    id: "hermes",
    list: async (input) => (await load()).list(input),
    session: async (input) => (await load()).session!(input),
    pending: () => ready?.pending?.() ?? false,
    problem: () => ready?.problem?.(),
  }
}
