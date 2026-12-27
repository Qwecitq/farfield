import { describe, expect, it } from 'vitest'
import { appAssetUrl, appBasePath, appRootUrl, serviceWorkerUrl } from './appPaths.ts'
import { isStatsRoute } from './metrics.ts'

describe('GitHub Pages base path', () => {
  it('resolves PWA assets and pairing roots under /farfield/', () => {
    expect(appBasePath('/farfield/')).toBe('/farfield/')
    expect(appAssetUrl('manifest.webmanifest', '/farfield/')).toBe('/farfield/manifest.webmanifest')
    expect(serviceWorkerUrl('/farfield/')).toBe('/farfield/sw.js')
    expect(appRootUrl('https://qwecitq.github.io', '/farfield/')).toBe('https://qwecitq.github.io/farfield/')
  })

  it('treats /farfield/stats and ?stats=1 as the stats view', () => {
    expect(isStatsRoute({ pathname: '/farfield/stats', search: '' }, '/farfield/')).toBe(true)
    expect(isStatsRoute({ pathname: '/farfield/', search: '?stats=1' }, '/farfield/')).toBe(true)
    expect(isStatsRoute({ pathname: '/farfield/', search: '' }, '/farfield/')).toBe(false)
  })
})
