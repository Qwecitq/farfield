import type { ChimeTone } from '../core/types.ts'

export type ChimeCue = 'break-start' | 'break-end'

export interface ChimeNote {
  freq: number
  type: OscillatorType
  gain: number
  startOffset: number
  duration: number
  attack: number
  release: number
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
// App-level ceiling: the theoretical maximum of simultaneously playing notes
// stays below full scale. We use sequential pulses, not a higher peak or an
// OS-volume override. Sustained mid-frequency notes remain more noticeable at
// low speaker volume; hardware/mute settings can still make them inaudible.
export const SAFE_CHIME_PEAK = 0.8

export function peakSimultaneousGain(notes: ChimeNote[], gains: number[]): number {
  // The sum can only increase at a note onset; zero-amplitude releases at the
  // exact end do not overlap a later pulse. This is a conservative bound on
  // the actual waveform, even if phases constructively interfere.
  return notes.reduce((peak, onset) => Math.max(peak, notes.reduce(
    (sum, note, i) => sum + (note.startOffset <= onset.startOffset &&
      onset.startOffset < note.startOffset + note.duration ? gains[i]! : 0), 0,
  )), 0)
}

export function normalizedChimeGains(notes: ChimeNote[], volume: number): number[] {
  const safeVolume = Number.isFinite(volume) ? Math.max(0, Math.min(100, volume)) / 100 : 0
  const weights = notes.map(note => note.gain)
  const bound = peakSimultaneousGain(notes, weights)
  return weights.map(weight => bound > 0 ? weight / bound * SAFE_CHIME_PEAK * safeVolume : 0)
}

function pulse(freq: number, type: OscillatorType, startOffset: number, duration: number, gain: number): ChimeNote {
  return { freq, type, gain, startOffset, duration, attack: 0.035, release: 0.12 }
}

function motif(high: number, low: number, type: OscillatorType): Record<ChimeCue, ChimeNote[]> {
  return {
    // Descending two-note phrase, repeated once. Four isolated pulses with
    // genuine silence between them: prominent but bounded (~1.6 seconds).
    'break-start': [
      pulse(high,type,0,.32,.24), pulse(low,type,.43,.32,.22),
      pulse(high,type,.86,.32,.24), pulse(low,type,1.29,.32,.22),
    ],
    // Ascending, shorter three-note cue clearly distinguishes break end.
    'break-end': [
      pulse(low,type,0,.26,.22), pulse(high,type,.36,.26,.24),
      pulse(high,type,.72,.26,.24),
    ],
  }
}

const MOTIFS: Record<ChimeTone, Record<ChimeCue, ChimeNote[]>> = {
  soft: motif(1174.66, 880, 'sine'),
  bell: motif(1567.98, 1174.66, 'sine'),
  wood: motif(987.77, 739.99, 'triangle'),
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
    // Modest attack and release avoid clicks. A short plateau preserves
    // audible energy rather than decaying exponentially almost immediately.
    const target = targets[index]!
    gain.gain.setValueAtTime(0, start)
    gain.gain.linearRampToValueAtTime(target, attackAt)
    gain.gain.setValueAtTime(target, end - note.release)
    gain.gain.linearRampToValueAtTime(0, end)
    osc.connect(gain)
    gain.connect(ctx.destination)
    osc.start(start)
    osc.stop(end + 0.02)
    playing.push(osc)
  }
}
