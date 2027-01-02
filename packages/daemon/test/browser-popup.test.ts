import { expect, test } from "bun:test"
import { popupScript } from "../src/browser-extension-files"

test('browser grants reflect denial, revocation and separate tab preferences', async () => {
  const nodes: Record<string, any> = {}
  const origins = new Set<string>()
  let accept = false
  const prefs = { organizeTabs: false }
  const chrome = {
    tabs: { query: async () => [{ url: 'https://example.org/a' }] },
    storage: { local: { get: async () => prefs, set: async (update: object) => Object.assign(prefs, update) } },
    permissions: {
      contains: async (p: { origins: string[] }) => p.origins.every(o => origins.has(o)),
      request: async (p: { origins: string[] }) => accept && p.origins.every(o => origins.add(o)),
      remove: async (p: { origins: string[] }) => p.origins.every(o => origins.delete(o)),
    },
  }
  new Function('chrome', 'document', popupScript)(chrome, { getElementById: (id: string) => nodes[id] ??= {} })
  await Bun.sleep(0)
  const set = async (id: string, checked: boolean) => {
    nodes[id].checked = checked
    await nodes[id].onchange()
  }
  expect(nodes.all.checked).toBe(false)
  await set('all', true)
  expect(nodes.all.checked).toBe(false)
  accept = true
  await set('grant', true)
  await set('all', true)
  expect([...origins]).toEqual(['https://example.org/*', 'http://*/*', 'https://*/*'])
  expect(nodes.grant.disabled).toBe(true)
  expect(prefs.organizeTabs).toBe(false)
  await set('organize', true)
  await set('all', false)
  expect([...origins]).toEqual(['https://example.org/*'])
  expect(nodes.grant.disabled).toBe(false)
  expect(prefs.organizeTabs).toBe(true)
})
