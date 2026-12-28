import type { ChimeTone } from '../core/types.ts'

export type ChimeCue = 'break-start' | 'break-end'

export interface ChimeNote {
  freq: number
  type: OscillatorType
  gain: number
  startOffset: number
  duration: number
  attack: number
}

export interface ChimeMotif {
  tone: ChimeTone
  cue: ChimeCue
  notes: ChimeNote[]
  peakGain: number
}

let context: AudioContext | null = null
let unlocked = false
let playing: OscillatorNode[] = []
let playGeneration = 0
// App-level ceiling: maximum theoretical sum of overlapping oscillator gains
// stays below full-scale output. OS/browser/system volume remains untouched.
export const SAFE_CHIME_PEAK = 0.8
export function normalizedChimeGains(notes: ChimeNote[], volume: number): number[] {
  const safeVolume = Number.isFinite(volume) ? Math.max(0, Math.min(100, volume)) / 100 : 0
  const sum = notes.reduce((total, note) => total + note.gain, 0)
  return notes.map(note => sum > 0 ? note.gain / sum * SAFE_CHIME_PEAK * safeVolume : 0)
}

const MOTIFS: Record<ChimeTone, Record<ChimeCue, ChimeNote[]>> = {
  soft: {
    'break-start': [
      { freq: 523.25, type: 'sine', gain: 0.22, startOffset: 0, duration: 0.95, attack: 0.06 },
      { freq: 392.0, type: 'sine', gain: 0.2, startOffset: 0.3, duration: 1.15, attack: 0.07 },
    ],
    'break-end': [
      { freq: 392.0, type: 'sine', gain: 0.2, startOffset: 0, duration: 0.9, attack: 0.06 },
      { freq: 587.33, type: 'sine', gain: 0.24, startOffset: 0.28, duration: 1.2, attack: 0.06 },
    ],
  },
  bell: {
    'break-start': [
      { freq: 987.77, type: 'sine', gain: 0.18, startOffset: 0, duration: 1.05, attack: 0.04 },
      { freq: 659.25, type: 'sine', gain: 0.16, startOffset: 0.22, duration: 1.25, attack: 0.05 },
    ],
    'break-end': [
      { freq: 659.25, type: 'sine', gain: 0.16, startOffset: 0, duration: 0.95, attack: 0.04 },
      { freq: 1046.5, type: 'sine', gain: 0.2, startOffset: 0.24, duration: 1.3, attack: 0.05 },
    ],
  },
  wood: {
    'break-start': [
      { freq: 392.0, type: 'triangle', gain: 0.26, startOffset: 0, duration: 0.7, attack: 0.03 },
      { freq: 293.66, type: 'triangle', gain: 0.24, startOffset: 0.2, duration: 0.85, attack: 0.04 },
    ],
    'break-end': [
      { freq: 329.63, type: 'triangle', gain: 0.24, startOffset: 0, duration: 0.7, attack: 0.03 },
      { freq: 440.0, type: 'triangle', gain: 0.26, startOffset: 0.18, duration: 0.9, attack: 0.04 },
    ],
  },
}

function getContext(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  if (!context) context = new Ctor()
  return context
}

export function chimeMotif(tone: ChimeTone, cue: ChimeCue): ChimeMotif {
  const notes = MOTIFS[tone][cue]
  return {
    tone,
    cue,
    notes,
    peakGain: Math.max(...notes.map((note) => note.gain)),
  }
}

export function resetAudioForTests(): void {
  context = null
  unlocked = false
  playing = []
  playGeneration += 1
}

function playSilentUnlock(ctx: AudioContext): void {
  const buffer = ctx.createBuffer(1, 1, ctx.sampleRate || 22050)
  const source = ctx.createBufferSource()
  source.buffer = buffer
  source.connect(ctx.destination)
  source.start(0)
}

export async function unlockAudio(): Promise<void> {
  const ctx = getContext()
  if (!ctx) return
  if (ctx.state !== 'running') {
    try {
      await ctx.resume()
    } catch {
      return
    }
  }
  if (ctx.state === 'running' && !unlocked) {
    playSilentUnlock(ctx)
    unlocked = true
  }
}

export function installAudioUnlock(): () => void {
  if (typeof window === 'undefined') return () => undefined
  const onGesture = () => {
    void unlockAudio()
  }
  window.addEventListener('pointerdown', onGesture)
  window.addEventListener('keydown', onGesture)
  return () => {
    window.removeEventListener('pointerdown', onGesture)
    window.removeEventListener('keydown', onGesture)
  }
}

function stopPlayingOscillators(): void {
  if (!context) return
  for (const osc of playing) { try { osc.stop(context.currentTime) } catch { /* already ended */ } }
  playing = []
}

export function stopChime(): void {
  playGeneration += 1 // invalidate audio that is still waiting for async unlock
  stopPlayingOscillators()
}

export async function playChime(tone: ChimeTone, cue: ChimeCue = 'break-start', volume = 100): Promise<void> {
  const generation = ++playGeneration
  const ctx = getContext()
  if (!ctx) return
  await unlockAudio()
  if (generation !== playGeneration || ctx.state !== 'running') return
  const motif = chimeMotif(tone, cue)
  const targets = normalizedChimeGains(motif.notes, volume)
  const now = ctx.currentTime
  // Replace an in-flight motif instead of summing multiple loud motifs
  // (e.g., rapid test taps or a break end shortly after its start).
  stopPlayingOscillators()
  if (!targets.some(gain => gain > 0)) return
  for (const [index, note] of motif.notes.entries()) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    const start = now + note.startOffset
    const attackAt = start + note.attack
    const end = start + note.duration
    osc.type = note.type
    osc.frequency.value = note.freq
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, targets[index]!), attackAt)
    gain.gain.exponentialRampToValueAtTime(0.0001, end)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(start)
    osc.stop(end + 0.02)
    playing.push(osc)
  }
}
