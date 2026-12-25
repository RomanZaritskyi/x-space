import { randomUUID } from 'node:crypto'
import { defineConfig } from 'vite'

export default defineConfig(({ command }) => {
  const version = command === 'build' ? randomUUID() : null
  return {
    define: { __XSPACE_BUILD_ID__: JSON.stringify(version) },
    plugins: version ? [{
      name: 'xspace-app-version',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: 'app-version.json', source: JSON.stringify({ version }) })
      },
    }] : [],
  }
})
