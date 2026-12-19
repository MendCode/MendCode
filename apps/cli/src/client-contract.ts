/**
 * The client contract (docs/client-contract.md): the part of the opt-in HTTP API a third-party terminal or app may build on.
 * `generate --httpapi --contract` prints it as OpenAPI 3.1; `docs/client-contract.openapi.json` is that output, kept equal by a test.
 * The version rises only when a listed route or its schema changes in a way an existing client would notice; routes outside
 * this list are not part of the contract and may change in any release.
 */
export const CLIENT_CONTRACT_VERSION = "1"

/** Methods per route, in the order the document lists them. */
export const CLIENT_CONTRACT_ROUTES: Record<string, readonly string[]> = {
  "/global/health": ["get"],
  "/global/event": ["get"],
  "/agent": ["get"],
  "/provider": ["get"],
  "/command": ["get"],
  "/session": ["get", "post"],
  "/session/status": ["get"],
  "/session/{sessionID}": ["get", "patch", "delete"],
  "/session/{sessionID}/message": ["get", "post"],
  "/session/{sessionID}/message/{messageID}": ["get"],
  "/session/{sessionID}/prompt_async": ["post"],
  "/session/{sessionID}/abort": ["post"],
  "/session/{sessionID}/cancel-turn": ["post"],
  "/session/{sessionID}/fork": ["post"],
  "/session/{sessionID}/todo": ["get"],
  "/session/{sessionID}/diff": ["get"],
  "/session/{sessionID}/permissions/{permissionID}": ["post"],
  "/permission": ["get"],
  "/permission/{requestID}/reply": ["post"],
  "/question": ["get"],
  "/question/{requestID}/reply": ["post"],
  "/question/{requestID}/reject": ["post"],
}

type Spec = Record<string, unknown> & { paths?: Record<string, Record<string, unknown>>; components?: Record<string, unknown> }

/** The full HTTP document narrowed to the contract's routes, its own title and its own version. */
export function clientContract(spec: Spec): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {}
  for (const [route, methods] of Object.entries(CLIENT_CONTRACT_ROUTES)) {
    const source = spec.paths?.[route]
    if (!source) throw new Error(`[CONTRACT]: ${route} is in the client contract but not in the HTTP API`)
    const kept: Record<string, unknown> = {}
    for (const method of methods) {
      if (!source[method]) throw new Error(`[CONTRACT]: ${method.toUpperCase()} ${route} is in the client contract but not in the HTTP API`)
      kept[method] = source[method]
    }
    paths[route] = kept
  }
  const { securitySchemes } = (spec.components ?? {}) as { securitySchemes?: unknown }
  return {
    openapi: spec.openapi,
    info: { title: "MendCode client contract", version: CLIENT_CONTRACT_VERSION, description: "The HTTP and SSE routes a third-party terminal or app may build on. See docs/client-contract.md." },
    "x-mendcode-client-contract": CLIENT_CONTRACT_VERSION,
    security: spec.security,
    components: { securitySchemes },
    paths,
  }
}
