import type { CompletionSound } from '@batonstand/protocol'

/**
 * The app's sounds, synthesized here so none are anyone else's: a few decaying tones each,
 * as 16-bit mono WAV.
 */
const RATE = 44_100

interface Tone {
  /** Hertz. */
  pitch: number
  /** Seconds from the start. */
  at: number
  /** Seconds it takes to fade to a thousandth. */
  fade: number
  /** 0–1. */
  volume: number
}

const SOUNDS: Record<Exclude<CompletionSound, 'none'>, Tone[]> = {
  // Two bell notes, a fourth apart.
  chime: [
    { pitch: 880, at: 0, fade: 0.7, volume: 0.35 },
    { pitch: 1174.66, at: 0.14, fade: 0.9, volume: 0.35 },
  ],
  // Two short low taps.
  knock: [
    { pitch: 196, at: 0, fade: 0.12, volume: 0.7 },
    { pitch: 196, at: 0.16, fade: 0.14, volume: 0.6 },
  ],
  // A major chord, one note after another.
  rise: [
    { pitch: 523.25, at: 0, fade: 0.4, volume: 0.28 },
    { pitch: 659.25, at: 0.09, fade: 0.4, volume: 0.28 },
    { pitch: 783.99, at: 0.18, fade: 0.8, volume: 0.28 },
  ],
}

export function soundFile(name: Exclude<CompletionSound, 'none'>): Buffer {
  const tones = SOUNDS[name]
  const length = Math.ceil(Math.max(...tones.map((t) => t.at + t.fade)) * RATE)
  const samples = Buffer.alloc(length * 2)
  for (let i = 0; i < length; i++) {
    let value = 0
    for (const { pitch, at, fade, volume } of tones) {
      const t = i / RATE - at
      if (t < 0 || t > fade) continue
      // A few milliseconds in, so it doesn't click.
      const attack = Math.min(1, t / 0.004)
      value += volume * attack * 0.001 ** (t / fade) * Math.sin(2 * Math.PI * pitch * t)
    }
    samples.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value)) * 32_767), i * 2)
  }
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + samples.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  // PCM, one channel.
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(RATE, 24)
  header.writeUInt32LE(RATE * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(samples.length, 40)
  return Buffer.concat([header, samples])
}
