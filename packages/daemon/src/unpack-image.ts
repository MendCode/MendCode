import { createFrameReader, createFramedHost, encodeFrame } from "../../tools/src/framed-host"

// Only authenticated compressed data crosses the pipe, never a storage key or file path.
let host: ReturnType<typeof createFramedHost> | undefined
export async function unpackOffThread(bytes: Uint8Array) {
  if (!host || host.broken) {
    const compiled = /^(\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/.test(Bun.main)
    host = createFramedHost({ command: [process.execPath, compiled ? "__unpack-image" : import.meta.path], idleMs: 5000 })
  }
  return (await host.request({}, bytes)).payload
}

export async function runImageUnpack() {
  const { unpackImage } = await import("../../store/src/image-pack")
  const reader = createFrameReader<{ id: number }>()
  const out = Bun.stdout.writer()
  for await (const chunk of Bun.stdin.stream()) {
    for (const { header, payload } of reader.push(chunk)) {
      try { out.write(encodeFrame({ id: header.id }, unpackImage(payload))) }
      catch { out.write(encodeFrame({ id: header.id, ok: false, error: "[STORE]: invalid packed image" })) }
      await out.flush()
      Bun.gc(true)
    }
  }
  await out.end()
}

if (import.meta.main) await runImageUnpack()
