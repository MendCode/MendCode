import { isHostUnreachable, isNetworkError, isTlsError } from "./network-wait"
import { RetryableProviderError } from "./provider"

/** Each adapter prepares its own safe message before classification. */
export function classifyConnectionError(error: unknown, message: string) {
  if (error instanceof RetryableProviderError) {
    const wrapped = new RetryableProviderError(message, error.retryAfterMs, error.kind, error.immediate, error.providerPause)
    if (typeof error.hostUnreachable === "boolean") wrapped.hostUnreachable = error.hostUnreachable
    if (error.incompleteStream) wrapped.incompleteStream = true
    return wrapped
  }
  if (isTlsError(error)) return new Error(message)
  const failure = new RetryableProviderError(message, undefined, isNetworkError(error) ? "network" : "transient")
  if (isHostUnreachable(error)) failure.hostUnreachable = true
  return failure
}
