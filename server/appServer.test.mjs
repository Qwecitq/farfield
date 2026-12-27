import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cacheControlFor, createAppServer, safeFile } from './appServer.mjs'

const cleanups = []

afterEach(async () => {
  while (cleanups.length) {
    const close = cleanups.pop()
    await close()
  }
})

async function serveFixture() {
  const dir = await mkdtemp(join(tmpdir(), 'farfield-app-'))
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'assets'))
  await mkdir(join(dir, 'icons'))
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>Farfield</title>')
  await writeFile(join(dir, 'sw.js'), 'self.addEventListener("fetch", () => {})')
  await writeFile(join(dir, 'manifest.webmanifest'), '{"name":"Farfield"}')
  await writeFile(join(dir, 'favicon.svg'), '<svg></svg>')
  await writeFile(join(dir, 'icons', 'icon-192.png'), 'png')
  await writeFile(join(dir, 'assets', 'index-abc123.js'), 'console.log("farfield")')

  const server = createAppServer(dir)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise((resolve) => server.close(resolve)))
  const { port } = server.address()
  return `http://127.0.0.1:${port}`
}

describe('app server', () => {
  it('returns 400 for malformed percent-encoded URLs', async () => {
    const base = await serveFixture()
    for (const path of ['/%', '/%zz', '/%E0%A4%A']) {
      const response = await fetch(`${base}${path}`)
      expect(response.status).toBe(400)
    }
    expect(safeFile('/%zz').status).toBe(400)
  })

  it('sets cache headers by asset kind', async () => {
    const base = await serveFixture()
    const hashed = await fetch(`${base}/assets/index-abc123.js`)
    const index = await fetch(`${base}/index.html`)
    const spa = await fetch(`${base}/stats`)
    const worker = await fetch(`${base}/sw.js`)
    const manifest = await fetch(`${base}/manifest.webmanifest`)
    const icon = await fetch(`${base}/icons/icon-192.png`)
    const favicon = await fetch(`${base}/favicon.svg`)

    expect(hashed.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(index.headers.get('cache-control')).toBe('no-cache')
    expect(spa.headers.get('cache-control')).toBe('no-cache')
    expect(worker.headers.get('cache-control')).toBe('no-cache')
    expect(manifest.headers.get('cache-control')).toBe('no-cache')
    expect(icon.headers.get('cache-control')).toBe('public, max-age=3600')
    expect(favicon.headers.get('cache-control')).toBe('public, max-age=3600')
    expect(cacheControlFor('/assets/index-abc123.js', '/tmp/dist/assets/index-abc123.js')).toBe(
      'public, max-age=31536000, immutable',
    )
  })
})
