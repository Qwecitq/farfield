import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vitest/config'

function metricsApiPlugin(): Plugin {
  return {
    name: 'farfield-metrics-api',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (!req.url?.startsWith('/api/metrics')) {
          next()
          return
        }
        void import('./server/metricsHttp.mjs').then(({ handleMetricsRequest }) => handleMetricsRequest(req, res))
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), tailwindcss(), metricsApiPlugin()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'server/**/*.test.mjs'],
    // PGlite cold-start can exceed Vitest's 5s default on slower disks.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
