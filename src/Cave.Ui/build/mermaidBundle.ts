import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { gzipSync } from 'node:zlib'
import type { Plugin } from 'vite'

const moduleId = 'virtual:cave-mermaid-gzip'
const resolvedId = `\0${moduleId}`
const elementId = 'cave-mermaid-gzip'

/** Keeps the compressed renderer last in the self-contained document, outside its startup module. */
export function mermaidBundle(): Plugin {
  let building = false
  return {
    name: 'cave-mermaid-bundle',
    configResolved: (config) => { building = config.command === 'build' },
    resolveId: (id) => id === moduleId ? resolvedId : null,
    async load(id) {
      if (id !== resolvedId) return null
      const bundle = createRequire(import.meta.url).resolve('mermaid/dist/mermaid.min.js')
      this.addWatchFile(bundle)
      const compressed = building ? null : await compressRenderer(bundle)
      return `export const rendererElementId = ${JSON.stringify(elementId)}; export default ${JSON.stringify(compressed)};`
    },
    transformIndexHtml: {
      order: 'post',
      async handler(_html, context) {
        if (!context.bundle) return
        const bundle = createRequire(import.meta.url).resolve('mermaid/dist/mermaid.min.js')
        return [{
          tag: 'script', attrs: { id: elementId, type: 'text/plain' },
          children: await compressRenderer(bundle), injectTo: 'body',
        }]
      },
    },
  }
}

async function compressRenderer(path: string): Promise<string> {
  return gzipSync(await readFile(path), { level: 9 }).toString('base64')
}
