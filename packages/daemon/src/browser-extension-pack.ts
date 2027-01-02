import { pageScript } from './browser-extension-page'
import { batchScript } from './browser-extension-batch'
import { tabLogic, tabActions } from './browser-extension-tabs'

// Build-time only. Keep the readable sources out of the compiled daemon's payload.
export function packedWorker(worker: string) {
  const script = worker + pageScript + batchScript + tabLogic + tabActions
  const compact = new Bun.Transpiler({loader:'js',minifyWhitespace:true}).transformSync(script)
  return Buffer.from(Bun.gzipSync(compact)).toString('base64')
}
