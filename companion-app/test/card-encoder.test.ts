import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cardEncodedLastTime, registerCardEncoder } from '../src/main/cardEncoder'
import { cardEncodesH264 } from '../src/renderer/webrtc/cardEncoder'
import { IPC_CARD_ENCODES } from '../src/shared/ipc'

const { handlers, pages } = vi.hoisted(() => ({
  handlers: new Map<string, () => unknown>(),
  pages: [] as { closed: boolean }[]
}))

/*
 * Koder widać TYLKO na stronie otwartej przez proces główny. Sprawdzany w oknie
 * potrafi zatrzymać w nim każdy obraz, więc okno nie ma prawa go dotknąć.
 */
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: () => unknown) => handlers.set(channel, handler)
  },
  WebContentsView: class {
    closed = false
    webContents = {
      loadURL: () => Promise.resolve(),
      executeJavaScript: (code: string): Promise<unknown> =>
        new Function('VideoEncoder', 'VideoFrame', `return ${code}`)(FakeEncoder, FakeFrame).catch(
          (err: unknown) => {
            // Tak robi Electron 45: z DOMException zostaje po drodze pusty obiekt.
            throw err instanceof DOMException ? {} : err
          }
        ),
      close: () => {
        this.closed = true
      }
    }

    constructor() {
      pages.push(this)
    }
  }
}))

/*
 * Atrapa kodera zachowuje się jak przeglądarka: `encode` na zamkniętym koderze
 * rzuca, błąd przychodzi zwrotnie i sam zamyka koder, a za mały bufor klatki
 * to wyjątek.
 */
let supported: boolean | 'silent'
let mode: 'packet' | 'silent' | 'error'
const encoders: FakeEncoder[] = []

class FakeFrame {
  constructor(pixels: Uint8Array, init: VideoFrameBufferInit) {
    if (pixels.byteLength < (init.codedWidth * init.codedHeight * 3) / 2) {
      throw new TypeError('za mało danych na klatkę')
    }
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
}

let workDir: string

beforeEach(() => {
  workDir = mkdtempSync(join(tmpdir(), 'card-'))
  supported = true
  mode = 'packet'
  encoders.length = 0
  pages.length = 0
  registerCardEncoder(workDir)
  vi.stubGlobal('window', {
    companion: { cardEncodesH264: async () => handlers.get(IPC_CARD_ENCODES)?.() }
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  rmSync(workDir, { recursive: true, force: true })
})

test('karta, która oddała paczkę, koduje', async () => {
  await expect(cardEncodesH264()).resolves.toBe(true)
  // Niezamknięta strona trzymałaby proces i koder karty do końca działania aplikacji.
  expect(pages).toMatchObject([{ closed: true }])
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
  expect(pages).toMatchObject([{ closed: true }])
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

test('następne uruchomienie wie, czy karta ostatnio kodowała', async () => {
  // Od tego zależy szybsze przechwytywanie, które nie przeżywa awarii procesu graficznego.
  expect(cardEncodedLastTime(workDir)).toBe(false)
  await cardEncodesH264()
  expect(cardEncodedLastTime(workDir)).toBe(true)
  mode = 'error'
  await expect(cardEncodesH264()).rejects.toThrow()
  expect(cardEncodedLastTime(workDir)).toBe(false)
  mode = 'packet'
  await cardEncodesH264()
  supported = false
  await cardEncodesH264()
  expect(cardEncodedLastTime(workDir)).toBe(false)
})

test('nieudany zapis na dysku nie psuje sprawdzenia karty', async () => {
  rmSync(workDir, { recursive: true, force: true })
  await expect(cardEncodesH264()).resolves.toBe(true)
})
