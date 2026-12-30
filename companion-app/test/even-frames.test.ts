import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { evenFrame, evenFrames } from '../src/renderer/webrtc/evenFrames'

/*
 * Atrapa pilnuje tego, co przeglądarka: przycięcie to nowa klatka, starą trzeba zamknąć,
 * a kopia niesie dane przechwycenia oryginału (`capture`) i nadajnik ją wyrzuca.
 */
class FakeCanvas {
  capture = {}
  constructor(
    readonly displayWidth: number,
    readonly displayHeight: number
  ) {}
  getContext(): object {
    return { drawImage: () => {} }
  }
}

class FakeFrame {
  closed = false
  displayWidth: number
  displayHeight: number
  timestamp: number
  capture: object

  constructor(source: FakeCanvas | FakeFrame, init?: VideoFrameInit) {
    this.displayWidth = init?.visibleRect?.width ?? source.displayWidth
    this.displayHeight = init?.visibleRect?.height ?? source.displayHeight
    this.timestamp = init?.timestamp ?? (source instanceof FakeFrame ? source.timestamp : 0)
    this.capture = source.capture
  }

  clone(): FakeFrame {
    return new FakeFrame(this)
  }

  close(): void {
    this.closed = true
  }
}

const frame = (displayWidth: number, displayHeight: number, timestamp = 0): FakeFrame =>
  new FakeFrame(new FakeCanvas(displayWidth, displayHeight), { timestamp })

beforeEach(() => {
  vi.stubGlobal('VideoFrame', FakeFrame)
  vi.stubGlobal('OffscreenCanvas', FakeCanvas)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

test.each([
  [1921, 1081, 1920, 1080],
  [1920, 1081, 1920, 1080],
  [1001, 776, 1000, 776]
])('klatka %i×%i traci nieparzysty piksel', (width, height, evenWidth, evenHeight) => {
  const source = frame(width, height)
  const result = evenFrame(source as unknown as VideoFrame)
  expect([result.displayWidth, result.displayHeight]).toEqual([evenWidth, evenHeight])
  // Niezamknięta trzyma bufor przechwytywania i po kilku klatkach obraz staje.
  expect(source.closed).toBe(true)
})

test('parzysta klatka przechodzi bez zmian', () => {
  const source = frame(3840, 2160)
  expect(evenFrame(source as unknown as VideoFrame)).toBe(source)
  expect(source.closed).toBe(false)
})

/**
 * Zegar ukrytego okna, tak jak liczy go Chromium: pobudka raz na sekundę i lekko spóźniona.
 * Start wypada tu tuż po pobudce, bo wtedy okres równej sekundy przesypia co drugą.
 */
function hiddenWindowInterval(run: () => void, period: number): void {
  let due = performance.now() + period
  const sleep = (): void => {
    const wakeUp = Math.ceil((due + 5) / 1_000) * 1_000 - 5
    setTimeout(() => {
      run()
      due = performance.now() + period - ((performance.now() - due) % period)
      sleep()
    }, wakeUp + 10 - performance.now())
  }
  sleep()
}

/** Uruchamia `evenFrames` na atrapach. Oddaje wejście z przechwytywania i to, co zakodował nadajnik. */
function start(hidden = false): {
  capture: ReadableStreamDefaultController<FakeFrame>
  encoded: FakeFrame[]
} {
  vi.useFakeTimers({
    toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'performance']
  })
  if (hidden) vi.stubGlobal('setInterval', hiddenWindowInterval)
  const encoded: FakeFrame[] = []
  let capture!: ReadableStreamDefaultController<FakeFrame>
  let busyUntil = 0
  vi.stubGlobal(
    'MediaStreamTrackProcessor',
    class {
      readable = new ReadableStream<FakeFrame>({ start: (controller) => void (capture = controller) })
    }
  )
  vi.stubGlobal(
    'MediaStreamTrackGenerator',
    class {
      writable = new WritableStream<FakeFrame>({
        write: (sent) => {
          if (sent.capture === encoded.at(-1)?.capture || performance.now() < busyUntil) return
          encoded.push(sent)
          busyUntil = performance.now() + 10
        }
      })
      stop(): void {}
    }
  )
  evenFrames({} as MediaStreamTrack)
  return { capture, encoded }
}

test('nieruchome okno powtarza ostatnią klatkę, dopóki trwa przechwytywanie', async () => {
  // Bez tego widz, który wszedł po ostatniej zmianie w oknie, ma czarny kafelek.
  const { capture, encoded } = start()
  capture.enqueue(frame(1921, 1081, 5_000))
  await vi.advanceTimersByTimeAsync(2_000)
  // Znacznik czasu musi rosnąć, bo klatkę ze starym nadajnik wyrzuca.
  expect(encoded.map((f) => f.timestamp)).toEqual([5_000, 905_000, 1_805_000])
  expect(encoded.map((f) => f.displayWidth)).toEqual([1920, 1920, 1920])

  capture.close()
  await vi.advanceTimersByTimeAsync(3_000)
  expect(encoded).toHaveLength(3)
})

test('ukryte okno też powtarza klatkę co sekundę', async () => {
  const { capture, encoded } = start(true)
  capture.enqueue(frame(1920, 1080))
  await vi.advanceTimersByTimeAsync(6_100)
  expect(encoded).toHaveLength(7)
})

test('zmiana tuż po powtórce nie czeka na następną powtórkę', async () => {
  const { capture, encoded } = start()
  capture.enqueue(frame(1920, 1080, 0))
  await vi.advanceTimersByTimeAsync(901)
  expect(encoded).toHaveLength(2)
  capture.enqueue(frame(1280, 720, 901_000))
  await vi.advanceTimersByTimeAsync(40)
  expect(encoded.at(-1)?.displayWidth).toBe(1280)
})
