import { createComputerControl } from "../src/computer"

/**
 * Drives a real probe app through the same port the tools use, on the machine it runs on: list apps, start a control session, observe,
 * set and type text, press a button, click a plain label with the pointer, send keys, take screenshots and a navigation key. The probe
 * shows a text field "Name", a password field, a button "Add" that copies the field into "Result: <text>", and a label "Clicks: N".
 */
export async function driveProbe(input: { dir: string; platform: "linux" | "win32"; bundleID: string }) {
  const control = createComputerControl({ hasSession: () => true } as never, input.dir, { enabled: true, platform: input.platform })
  const port = control.port("session-real" as never)
  const signal = () => AbortSignal.timeout(60_000)
  const report: Record<string, unknown> = {}
  try {
    const apps = await port.session!({ action: "apps" }, signal())
    report.apps = apps.isError ? apps.output : (JSON.parse(apps.output).apps as { bundleID: string }[]).map((app) => app.bundleID)
    const activation = { sourceId: "real", text: "drive the probe", approve: async () => true }
    const started = await port.session!({ action: "start", mode: "control", bundleID: input.bundleID }, signal(), activation)
    report.start = started.output.slice(0, 2000)
    if (started.isError) return report
    const computerSessionID = JSON.parse(started.output).computerSessionID as string
    const observed = await port.observe!({ computerSessionID, full: true }, signal())
    report.tree = observed.isError ? observed.output : JSON.parse(observed.output).tree ?? observed.output
    if (observed.isError) return report
    const program = `
      const out = {}
      const trim = (value) => JSON.stringify(value).slice(0, 600)
      try { out.batch = trim(await tools.batch({ steps: [{ action: 'setValue', name: 'Name', value: 'hello' }, { action: 'press', name: 'Add' }] })) } catch (error) { out.batch = 'error: ' + error.message }
      out.result = (await tools.waitFor({ name: 'Result: hello', timeoutMs: 3000 })).matched
      try { out.typed = trim(await tools.typeText({ name: 'Name', value: '!é' })) } catch (error) { out.typed = 'error: ' + error.message }
      let look = await tools.observe({})
      out.afterTyping = (look.nodes.find((node) => node.name === 'Name') || {}).value
      try { out.click = trim(await tools.click({ name: 'Clicks: 0' })) } catch (error) { out.click = 'error: ' + error.message }
      out.clicks = (await tools.waitFor({ name: 'Clicks: 1', timeoutMs: 3000 })).matched
      try { out.end = trim(await tools.key({ name: 'Name', key: 'end' })) } catch (error) { out.end = 'error: ' + error.message }
      try { out.backspace = trim(await tools.key({ name: 'Name', key: 'backspace' })) } catch (error) { out.backspace = 'error: ' + error.message }
      look = await tools.observe({})
      out.afterKeys = (look.nodes.find((node) => node.name === 'Name') || {}).value
      // Tab moves the focus to the password: a key named for the window would land in it, so it is refused.
      try { out.toSecret = trim(await tools.key({ name: 'Name', key: 'tab' })) } catch (error) { out.toSecret = 'error: ' + error.message }
      look = await tools.observe({})
      try { out.secretKey = trim(await tools.key({ revision: look.revision, nodeID: look.nodes[0].id, key: 'home' })) } catch (error) { out.secretKey = 'error: ' + error.message }
      try { out.back = trim(await tools.key({ name: 'Name', key: 'end' })) } catch (error) { out.back = 'error: ' + error.message }
      out.windows = trim(await tools.windows({}))
      return out
    `
    const ran = await port.code!({ computerSessionID, code: program }, signal())
    report.code = ran.isError ? ran.output : JSON.parse(ran.output).value ?? JSON.parse(ran.output)
    const shot = await port.capture({}, signal())
    report.capture = shot.isError ? shot.output : { ...JSON.parse(shot.output), bytes: shot.images?.[0]?.bytes.length }
    if (!shot.isError) {
      const key = await port.key({ captureID: JSON.parse(shot.output).captureID, key: "tab" }, signal())
      report.key = key.output.slice(0, 600)
    }
    const looked = await port.observe!({ computerSessionID, screenshot: true }, signal())
    if (looked.isError) report.windowShot = looked.output
    else {
      const window = JSON.parse(looked.output)
      report.windowShot = window.screenshot ?? window.screenshotFallback
    }
    await port.session!({ action: "stop", computerSessionID }, signal())
    return report
  } finally { control.stop() }
}
