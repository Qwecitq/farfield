import type { ChimeTone } from '../core/types.ts'

let context: AudioContext | null = null

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!context) context = new Ctor()
  return context
}

export async function unlockAudio(): Promise<void> {
  const ctx = getContext()
  if (ctx && ctx.state === 'suspended') await ctx.resume()
}

function tonePartials(tone: ChimeTone): { freq: number; type: OscillatorType; gain: number }[] {
  if (tone === 'bell') {
    return [
      { freq: 784, type: 'sine', gain: 0.045 },
      { freq: 1174, type: 'sine', gain: 0.02 },
    ]
  }
  if (tone === 'wood') {
    return [
      { freq: 392, type: 'triangle', gain: 0.05 },
      { freq: 523, type: 'sine', gain: 0.018 },
    ]
  }
  return [
    { freq: 523.25, type: 'sine', gain: 0.04 },
    { freq: 659.25, type: 'sine', gain: 0.028 },
  ]
}

export async function playChime(tone: ChimeTone): Promise<void> {
  const ctx = getContext()
  if (!ctx) return
  if (ctx.state === 'suspended') await ctx.resume()
  const now = ctx.currentTime
  for (const partial of tonePartials(tone)) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.type = partial.type
    osc.frequency.value = partial.freq
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(partial.gain, now + 0.03)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.15)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(now)
    osc.stop(now + 1.2)
  }
}
