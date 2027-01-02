/**
 * The one next action a computer-use error recommends, in a sentence: a model that reads "stale" or "covered" should not have to
 * guess between observing again, using another action and giving up. The first rule that matches the message decides.
 */
const RULES: [RegExp, string][] = [
  [/synthetic or detached activation|requires the current real user request/i, "Do not retry from an automatic notice. Ask the user to confirm in this chat which app to control."],
  [/delivery unknown|may have reached the app|effects (?:may be partial|are unknown)|result may be partial|value was not confirmed/i, "Do not repeat the action: observe again and check whether it took effect."],
  [/observe-only/i, "Start a new ComputerSession with mode \"control\" on the same app."],
  [/Secure field|secure or unknown|is secure/i, "Do not type secrets or into secure fields: ask the user to enter it themselves."],
  [/control are off|macOS only|Windows only|Unknown session/i, "Do not retry: tell the user what is off (/tier computer on) or that it is unavailable here."],
  [/Another capture is running|blocked while the action indicator/i, "Wait for the running operation to finish, then try once more."],
  [/No on-screen window|bounded PNG/i, "Capture the main display with no arguments, or a smaller region such as the window's bounds."],
  [/Another (?:ComputerSession operation|native computer program|computer program) is running/i, "Wait for the running operation to finish, then try once more."],
  [/target changed|exited|expired or stopped|was not found in this session|No running app/i, "Start a new session (computer_session apps lists the running apps)."],
  [/Foreground application changed|needs .* in front/i, "Use an accessibility action (press, setValue) that works in the background, or ask the user to bring the app forward."],
  [/Node does not support|Unexpected \w+ for|Invalid native action input|Not a (?:writable text|text input) node|Unsupported/i, "Use an action the node lists in its [actions]; for a button prefer press over click."],
  [/window was minimized/i, "Restore it with tools.selectWindow({windowID}) (tools.windows({}) lists it), observe, then act."],
  [/covers|obscured|outside the visible part|no screen bounds|hit-test/i, "Do not repeat the click: press the node (accessibility action), scroll it into view, or press the container it sits in."],
  [/no node named|nodes that do/i, "Pick one of the listed nodes, or observe again and use a node ID."],
  [/stale|does not belong to the current observation|node changed|observe again|capture again|Capture is missing/i, "Observe again, then act on the new revision."],
  [/unavailable|denied|Accessibility|Screen Recording|permission/i, "Do not retry: tell the user which permission or switch is missing."],
]
const DEFAULT = "Observe again and check the app before any retry."
const MARK = " Next: "

/** The message with its recommended next action appended once. `context` is what the rules read when the message alone does not say (an action that may have been delivered). */
export function withNext(message: string, context: string = message): string {
  if (message.includes(MARK.trim())) return message
  const rule = RULES.find(([pattern]) => pattern.test(context))
  return `${message}${/[.!?)]$/.test(message) ? "" : "."}${MARK}${rule ? rule[1] : DEFAULT}`
}
