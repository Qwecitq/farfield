import { describe, expect, it } from 'vitest'
import { isBotUserAgent, parseMetricEvent, platformFromUserAgent } from './metricsCore.mjs'

describe('metrics core', () => {
  it('classifies platforms and crawlers', () => {
    expect(platformFromUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)')).toBe('ios')
    expect(platformFromUserAgent('Mozilla/5.0 (Linux; Android 14)')).toBe('android')
    expect(platformFromUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)')).toBe('windows')
    expect(isBotUserAgent('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe(true)
    expect(isBotUserAgent('Mozilla/5.0 HeadlessChrome/120.0.0.0')).toBe(true)
    expect(isBotUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36')).toBe(false)
  })

  it('builds a daily visit dedupe key and rejects bad keys', () => {
    const parsed = parseMetricEvent(
      {
        eventType: 'visit',
        visitorKey: 'a'.repeat(32),
        sessionKey: 'b'.repeat(32),
        installMode: 'browser',
      },
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
      new Date('2026-12-27T15:00:00Z'),
    )
    expect(parsed.ok).toBe(true)
    expect(parsed.event.dedupeKey.startsWith('visit:2026-12-27:')).toBe(true)
    expect(parsed.event.platform).toBe('macos')

    const bad = parseMetricEvent(
      { eventType: 'visit', visitorKey: 'short', sessionKey: 'b'.repeat(32), installMode: 'browser' },
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
    )
    expect(bad.ok).toBe(false)
  })
})
