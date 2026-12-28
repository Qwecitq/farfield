import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  chimeMotif,
  normalizedChimeGains, SAFE_CHIME_PEAK, stopChime,
  installAudioUnlock,
  playChime,
  resetAudioForTests,
  unlockAudio,
} from './chime.ts'
import type { ChimeTone } from '../core/types.ts'

class FakeAudioContext {
  state: AudioContextState = 'suspended'
  currentTime = 0
  sampleRate = 22050
  destination = { id: 'destination' }
  oscillators: { frequency: { value: number }; type: string; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = []
  gains: { gain: { setValueAtTime: ReturnType<typeof vi.fn>; exponentialRampToValueAtTime: ReturnType<typeof vi.fn> } }[] = []
  buffersStarted = 0
  resume = vi.fn(async () => {
    this.state = 'running'
  })

  createOscillator() {
    const osc = {
      frequency: { value: 0 },
      type: 'sine',
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    }
    this.oscillators.push(osc)
    return osc
  }

  createGain() {
    const gain = {
      gain: {
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    }
    this.gains.push(gain)
    return gain
  }

  createBuffer() {
    return { duration: 0 }
  }

  createBufferSource() {
    return {
      buffer: null as unknown,
      connect: vi.fn(),
      start: vi.fn(() => {
        this.buffersStarted += 1
      }),
    }
  }
}

function installFakeAudio(): FakeAudioContext {
  const fake = new FakeAudioContext()
  resetAudioForTests()
  vi.stubGlobal(
    'AudioContext',
    vi.fn(function AudioContextMock() {
      return fake
    }),
  )
  return fake
}

afterEach(() => {
  resetAudioForTests()
  vi.unstubAllGlobals()
})

describe('chime motifs', () => {
  it('keeps every tone audible without clipping and distinguishes break start from break end', () => {
    const tones: ChimeTone[] = ['soft', 'bell', 'wood']
    for (const tone of tones) {
      const start = chimeMotif(tone, 'break-start')
      const end = chimeMotif(tone, 'break-end')
      expect(start.peakGain).toBeGreaterThanOrEqual(0.16)
      expect(end.peakGain).toBeGreaterThanOrEqual(0.16)
      expect(start.peakGain).toBeLessThanOrEqual(0.35)
      expect(end.peakGain).toBeLessThanOrEqual(0.35)
      expect(start.notes.map((note) => note.freq)).not.toEqual(end.notes.map((note) => note.freq))
      expect(start.notes[0]!.freq).toBeGreaterThan(start.notes[1]!.freq)
      expect(end.notes[0]!.freq).toBeLessThan(end.notes[1]!.freq)
      expect(start.notes.every((note) => note.attack >= 0.03)).toBe(true)
    }
  })
})

describe('Web Audio playback and unlock', () => {
  it('resumes a suspended context and plays the iOS silent unlock buffer', async () => {
    const fake = installFakeAudio()
    await unlockAudio()
    expect(fake.resume).toHaveBeenCalled()
    expect(fake.state).toBe('running')
    expect(fake.buffersStarted).toBe(1)
  })

  it('keeps unlock available after an interrupted context rejects resume', async () => {
    const fake = installFakeAudio()
    fake.state = 'interrupted' as AudioContextState
    fake.resume = vi.fn(async () => {
      throw new Error('resume blocked')
    })
    await expect(unlockAudio()).resolves.toBeUndefined()
    expect(fake.buffersStarted).toBe(0)
    expect(fake.state).toBe('interrupted')

    fake.resume = vi.fn(async () => {
      fake.state = 'running'
    })
    const stop = installAudioUnlock()
    window.dispatchEvent(new Event('pointerdown'))
    await unlockAudio()
    expect(fake.resume).toHaveBeenCalled()
    expect(fake.state).toBe('running')
    expect(fake.buffersStarted).toBe(1)
    stop()
  })

  it('unlocks on the first pointer or key gesture', async () => {
    const fake = installFakeAudio()
    const stop = installAudioUnlock()
    window.dispatchEvent(new Event('pointerdown'))
    await Promise.resolve()
    await unlockAudio()
    expect(fake.resume).toHaveBeenCalled()
    expect(fake.buffersStarted).toBe(1)
    stop()
  })

  it('plays distinct start and end cues for chime, bell, and wood', async () => {
    const fake = installFakeAudio()
    await playChime('soft', 'break-start')
    const startFreqs = fake.oscillators.map((osc) => osc.frequency.value)
    fake.oscillators.length = 0
    await playChime('soft', 'break-end')
    const endFreqs = fake.oscillators.map((osc) => osc.frequency.value)
    expect(startFreqs).toEqual(chimeMotif('soft', 'break-start').notes.map((note) => note.freq))
    expect(endFreqs).toEqual(chimeMotif('soft', 'break-end').notes.map((note) => note.freq))
    expect(startFreqs).not.toEqual(endFreqs)

    for (const tone of ['bell', 'wood'] as const) {
      fake.oscillators.length = 0
      await playChime(tone, 'break-start')
      expect(fake.oscillators.map((osc) => osc.frequency.value)).toEqual(
        chimeMotif(tone, 'break-start').notes.map((note) => note.freq),
      )
    }

    const peak = fake.gains[0]?.gain.exponentialRampToValueAtTime.mock.calls[0]?.[0]
    expect(peak).toBeGreaterThanOrEqual(0.16)
  })
})

describe('device volume normalization', () => {
  it('defaults to the safe app ceiling without clipping and scales linearly', () => {
    for (const tone of ['soft','bell','wood'] as const) {
      for (const cue of ['break-start','break-end'] as const) {
        const notes = chimeMotif(tone,cue).notes
        expect(normalizedChimeGains(notes,100).reduce((a,b)=>a+b,0)).toBeCloseTo(SAFE_CHIME_PEAK)
        expect(normalizedChimeGains(notes,50).reduce((a,b)=>a+b,0)).toBeCloseTo(SAFE_CHIME_PEAK/2)
        expect(normalizedChimeGains(notes,0)).toEqual(notes.map(()=>0))
      }
    }
  })
  it('actual played gains honor volume and replacement prevents repeated motif summing', async () => {
    const fake = installFakeAudio()
    await playChime('wood','break-start',100)
    const first = fake.oscillators.slice()
    const sum = fake.gains.reduce((n, x) => n + x.gain.exponentialRampToValueAtTime.mock.calls[0]![0], 0)
    expect(sum).toBeCloseTo(.8)
    await playChime('soft','break-end',50)
    expect(first.every(o => o.stop.mock.calls.length >= 2)).toBe(true)
    const last = fake.gains.slice(-2)
    expect(last.reduce((n,x)=>n+x.gain.exponentialRampToValueAtTime.mock.calls[0]![0],0)).toBeCloseTo(.4)
    const n=fake.oscillators.length
    stopChime()
    await playChime('soft','break-start',0)
    expect(fake.oscillators.length).toBe(n)
  })
})

it('mute/stop cancels a pending asynchronous audio unlock without playing a stale motif', async () => {
  const fake=installFakeAudio()
  let resume!:()=>void
  const waiting=new Promise<void>(resolve=>{resume=resolve})
  fake.resume=vi.fn(async()=>{await waiting;fake.state='running'})
  const pending=playChime('soft','break-start',100)
  stopChime()
  resume()
  await pending
  expect(fake.oscillators).toHaveLength(0)
  await playChime('soft','break-start',100)
  expect(fake.oscillators).toHaveLength(2)
})

it('a nonzero volume change cancels a queued loud cue; the next cue uses the lower gain', async () => {
  const fake=installFakeAudio()
  let resume!:()=>void
  const waiting=new Promise<void>(resolve=>{resume=resolve})
  fake.resume=vi.fn(async()=>{await waiting;fake.state='running'})
  const loud=playChime('wood','break-start',100)
  stopChime() // same cancellation invoked on a local alertVolume change
  resume()
  await loud
  expect(fake.oscillators).toHaveLength(0)
  await playChime('wood','break-start',37)
  expect(fake.gains.reduce((n,x)=>n+x.gain.exponentialRampToValueAtTime.mock.calls[0]![0],0)).toBeCloseTo(.8*.37)
})
