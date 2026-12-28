import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  chimeMotif,
  normalizedChimeGains, peakSimultaneousGain, SAFE_CHIME_PEAK, stopChime,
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
  gains: { gain: { setValueAtTime: ReturnType<typeof vi.fn>; linearRampToValueAtTime: ReturnType<typeof vi.fn> } }[] = []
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
        linearRampToValueAtTime: vi.fn(),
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

    const peak = fake.gains[0]?.gain.linearRampToValueAtTime.mock.calls[0]?.[0]
    expect(peak).toBeGreaterThanOrEqual(0.16)
  })
})

describe('device volume normalization', () => {
  it('defaults to the safe app ceiling without clipping and scales linearly', () => {
    for (const tone of ['soft','bell','wood'] as const) {
      for (const cue of ['break-start','break-end'] as const) {
        const notes = chimeMotif(tone,cue).notes
        expect(peakSimultaneousGain(notes,normalizedChimeGains(notes,100))).toBeCloseTo(SAFE_CHIME_PEAK)
        expect(peakSimultaneousGain(notes,normalizedChimeGains(notes,50))).toBeCloseTo(SAFE_CHIME_PEAK/2)
        expect(normalizedChimeGains(notes,0)).toEqual(notes.map(()=>0))
      }
    }
  })
  it('actual played gains honor volume and replacement prevents repeated motif summing', async () => {
    const fake = installFakeAudio()
    await playChime('wood','break-start',100)
    const first = fake.oscillators.slice()
    const gains = fake.gains.map(x=>x.gain.linearRampToValueAtTime.mock.calls[0]![0])
    expect(peakSimultaneousGain(chimeMotif('wood','break-start').notes,gains)).toBeCloseTo(.8)
    await playChime('soft','break-end',50)
    expect(first.every(o => o.stop.mock.calls.length >= 2)).toBe(true)
    const endNotes=chimeMotif('soft','break-end').notes
    const last = fake.gains.slice(-endNotes.length).map(x=>x.gain.linearRampToValueAtTime.mock.calls[0]![0])
    expect(peakSimultaneousGain(endNotes,last)).toBeCloseTo(.4)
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
  expect(fake.oscillators).toHaveLength(chimeMotif('soft','break-start').notes.length)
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
  expect(peakSimultaneousGain(chimeMotif('wood','break-start').notes,fake.gains.map(x=>x.gain.linearRampToValueAtTime.mock.calls[0]![0]))).toBeCloseTo(.8*.37)
})

describe('bounded audible alert waveform (mathematical only, no real playback)', () => {
  it('normalizes overlapping notes safely, not by summing sequential notes', () => {
    const notes=chimeMotif('soft','break-start').notes
    const overlap=[notes[0]!, {...notes[1]!,startOffset:.05}]
    const gains=normalizedChimeGains(overlap,100)
    expect(gains[0]!+gains[1]!).toBeCloseTo(.8)
    expect(peakSimultaneousGain(overlap,gains)).toBeCloseTo(.8)
    expect(normalizedChimeGains(notes,100)[0]).toBeCloseTo(.8)
  })
  it('samples each cue waveform and verifies full-scale headroom, distinct patterns and healthy RMS',()=>{
    for(const tone of ['soft','bell','wood'] as const) for(const cue of ['break-start','break-end'] as const){
      const notes=chimeMotif(tone,cue).notes
      const end=Math.max(...notes.map(n=>n.startOffset+n.duration))
      expect(end).toBeLessThan(2)
      expect(notes.length).toBe(cue==='break-start'?4:3)
      expect(notes.every(n=>n.freq>=700&&n.freq<=1600&&n.attack>=.03&&n.release>=.1)).toBe(true)
      expect(notes.every((n,i)=>i===0||n.startOffset>=notes[i-1]!.startOffset+notes[i-1]!.duration+.05)).toBe(true)
      const sampleRate=48000
      const sample=(volume:number)=>{
        const gains=normalizedChimeGains(notes,volume)
        let peak=0,squares=0,count=0
        for(let i=0;i<Math.ceil(end*sampleRate);i++){
          let y=0
          for(const [j,n] of notes.entries()){
            const t=i/sampleRate-n.startOffset
            if(t<0||t>=n.duration)continue
            const envelope=Math.min(1,t/n.attack,(n.duration-t)/n.release)
            const a=2*Math.PI*n.freq*t
            const wave=n.type==='triangle'?2/Math.PI*Math.asin(Math.sin(a)):Math.sin(a)
            y+=gains[j]!*envelope*wave
          }
          peak=Math.max(peak,Math.abs(y));squares+=y*y;count++
        }
        return {peak,rms:Math.sqrt(squares/count)}
      }
      const high=sample(100),low=sample(37),mute=sample(0)
      expect(high.peak).toBeLessThanOrEqual(.8000001)
      expect(high.peak).toBeGreaterThan(.7)
      expect(high.rms).toBeGreaterThan(.3)
      expect(low.rms).toBeCloseTo(high.rms*.37,5)
      expect(mute).toEqual({peak:0,rms:0})
    }
  })
  it('schedules every pulse with bounded attack, plateau and zero at release, and cancels all future pulses',async()=>{
    const fake=installFakeAudio()
    await playChime('soft','break-start',100)
    const notes=chimeMotif('soft','break-start').notes
    const targets=normalizedChimeGains(notes,100)
    expect(fake.oscillators).toHaveLength(notes.length)
    notes.forEach((n,i)=>{
      expect(fake.oscillators[i]!.start).toHaveBeenCalledWith(n.startOffset)
      expect(fake.gains[i]!.gain.setValueAtTime).toHaveBeenNthCalledWith(1,0,n.startOffset)
      expect(fake.gains[i]!.gain.linearRampToValueAtTime).toHaveBeenNthCalledWith(1,targets[i],n.startOffset+n.attack)
      expect(fake.gains[i]!.gain.setValueAtTime).toHaveBeenNthCalledWith(2,targets[i],n.startOffset+n.duration-n.release)
      expect(fake.gains[i]!.gain.linearRampToValueAtTime).toHaveBeenNthCalledWith(2,0,n.startOffset+n.duration)
    })
    stopChime()
    expect(fake.oscillators.every(o=>o.stop.mock.calls.at(-1)?.[0]===0)).toBe(true)
  })
})
