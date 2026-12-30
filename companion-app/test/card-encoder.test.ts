import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cardEncodesH264 } from '../src/renderer/webrtc/cardEncoder'

/*
 * Atrapa kodera zachowuje się jak przeglądarka: `encode` i `close` na
 * zamkniętym koderze rzucają, błąd przychodzi zwrotnie i sam zamyka koder,
 * a za mały bufor klatki to wyjątek.
 */
let supported: boolean | 'silent'
let mode: 'packet' | 'silent' | 'error'
const encoders: FakeEncoder[] = []
const frames: FakeFrame[] = []

class FakeFrame {
  closed = false

  constructor(pixels: Uint8Array, init: VideoFrameBufferInit) {
    if (pixels.byteLength < (init.codedWidth * init.codedHeight * 3) / 2) {
      throw new TypeError('za mało danych na klatkę')
    }
    frames.push(this)
  }

  close(): void {
    this.closed = true
  }
}

class FakeEncoder {
  state: CodecState = 'unconfigured'

  static isConfigSupported(config: VideoEncoderConfig): Promise<VideoEncoderSupport> {
    if (supported === 'silent') return new Promise(() => {})
    return Promise.resolve({ supported, config })
  }

  constructor(private readonly callbacks: VideoEncoderInit) {
    encoders.push(this)
  }

  configure(): void {
    this.state = 'configured'
    if (mode === 'error') {
      queueMicrotask(() => {
        this.state = 'closed'
        this.callbacks.error(new DOMException('koder popsuty', 'EncodingError'))
      })
    }
  }

  encode(): void {
    if (this.state !== 'configured') throw new DOMException('zamknięty', 'InvalidStateError')
    if (mode === 'packet') queueMicrotask(() => this.callbacks.output({} as EncodedVideoChunk))
  }

  close(): void {
    if (this.state === 'closed') throw new DOMException('zamknięty', 'InvalidStateError')
    this.state = 'closed'
  }
}

beforeEach(() => {
  supported = true
  mode = 'packet'
  encoders.length = 0
  frames.length = 0
  vi.stubGlobal('VideoEncoder', FakeEncoder)
  vi.stubGlobal('VideoFrame', FakeFrame)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test('karta, która oddała paczkę, koduje', async () => {
  await expect(cardEncodesH264()).resolves.toBe(true)
  // Niezamknięty koder zająłby kartę do końca działania aplikacji, a klatka to 3 MB.
  expect(encoders.map((encoder) => encoder.state)).toEqual(['closed'])
  expect(frames.length).toBeGreaterThan(0)
  expect(frames.every((frame) => frame.closed)).toBe(true)
})

test('brak kodera w karcie to `false`, a nie awaria', async () => {
  supported = false
  await expect(cardEncodesH264()).resolves.toBe(false)
  expect(encoders).toHaveLength(0)
})

test.each(['pytanie', 'koder'] as const)('milcząca karta (%s) to awaria po 3 s', async (silent) => {
  // Tak zachowują się niektóre AMD: przyjmują klatki i nic nie oddają.
  if (silent === 'pytanie') supported = 'silent'
  else mode = 'silent'
  vi.useFakeTimers()
  let settled = false
  const check = cardEncodesH264().finally(() => {
    settled = true
  })
  const failure = expect(check).rejects.toThrow()

  await vi.advanceTimersByTimeAsync(2_999)
  expect(settled).toBe(false)
  await vi.advanceTimersByTimeAsync(1)
  await failure
  expect(encoders.every((encoder) => encoder.state === 'closed')).toBe(true)
})

test('awaria kodera niesie swój powód', async () => {
  mode = 'error'
  await expect(cardEncodesH264()).rejects.toThrow('koder popsuty')
})

test('równoczesne pytania dzielą jedno sprawdzenie', async () => {
  // Kilku widzów na starcie to kilka pytań naraz, a karta ma limit koderów.
  await expect(Promise.all([cardEncodesH264(), cardEncodesH264()])).resolves.toEqual([true, true])
  expect(encoders).toHaveLength(1)
})

test('po awarii następne pytanie sprawdza kartę od nowa', async () => {
  mode = 'error'
  await expect(cardEncodesH264()).rejects.toThrow()
  mode = 'packet'
  await expect(cardEncodesH264()).resolves.toBe(true)
})
