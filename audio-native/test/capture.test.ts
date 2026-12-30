import { expect, test } from 'vitest'
import { AudioCapture, FORMAT, keepTimersPrecise, pidForWindow } from '../index.js'

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Zly PID to najczestszy blad wolajacego — mapowanie okna na proces moze
// zwrocic 0 albo undefined. Musi byc slychac to od razu, a nie dopiero
// jako cicha cisza w streamie.
test('odmawia PID-u, ktory nie jest liczba', () => {
  expect(() => new AudioCapture('explorer' as never)).toThrow(/PID/i)
})

// Windows aktywuje loopback dla NIEISTNIEJACEGO procesu bez bledu i podaje
// cisze w nieskonczonosc (sprawdzone probem: PID 999999 -> 48 000 ramek,
// same zera). Cicha awaria jest gorsza od glosnej, wiec sprawdzamy sami.
test('odmawia PID-u nieistniejacego procesu', () => {
  expect(() => new AudioCapture(999999)).toThrow(/proces/i)
})

// --- mapowanie okna na proces ---------------------------------------------

test('pidForWindow odmawia uchwytu, ktory nie jest liczba', () => {
  expect(() => pidForWindow('okno' as never)).toThrow(/uchwyt/i)
})

// Zamkniete albo zmyslone okno musi dac 0, a nie przypadkowy PID — inaczej
// przechwytywalibysmy dzwiek losowej aplikacji.
test('nieistniejace okno daje 0', () => {
  expect(pidForWindow(0)).toBe(0)
  expect(pidForWindow(123456789)).toBe(0)
})

// Proces bez wlasnej sesji audio TEZ dostaje ramki — strumien loopback chodzi
// zegarem silnika audio, nie aktywnoscia aplikacji. Zmierzone probem:
// powershell.exe, ktory nic nie gra, dal 95 520 ramek w 2 s (~48 kHz).
// Dzieki temu test nie potrzebuje niczego grajacego w tle.
test('przechwytywanie z zywego procesu dostarcza ramki PCM', async () => {
  const capture = new AudioCapture(process.pid)
  const chunks: Buffer[] = []

  capture.start((chunk: Buffer) => {
    chunks.push(chunk)
  })
  await sleep(1000)
  capture.stop()

  expect(chunks.length).toBeGreaterThan(0)
})

// Renderer musi znac format, zeby zbudowac AudioBuffer — inaczej kazda strona
// zgadywalaby 48 kHz osobno i rozjechalyby sie przy pierwszej zmianie.
test('modul podaje format, w ktorym oddaje probki', () => {
  expect(FORMAT).toEqual({
    sampleRate: 48000,
    channels: 2,
    bytesPerSample: 4,
    encoding: 'float32'
  })
})

test('kazdy pakiet zawiera cale ramki, nie ucieta probke', async () => {
  const capture = new AudioCapture(process.pid)
  const lengths: number[] = []

  capture.start((chunk: Buffer) => {
    lengths.push(chunk.length)
  })
  await sleep(500)
  capture.stop()

  const frameSize = FORMAT.channels * FORMAT.bytesPerSample
  expect(lengths.every((n) => n % frameSize === 0)).toBe(true)
})

test('tempo strumienia zgadza sie z deklarowanym formatem', async () => {
  const capture = new AudioCapture(process.pid)
  let bytes = 0

  capture.start((chunk: Buffer) => {
    bytes += chunk.length
  })
  await sleep(1000)
  capture.stop()

  const frames = bytes / (FORMAT.channels * FORMAT.bytesPerSample)
  // Szeroki margines: pierwsze pakiety potrafia sie spoznic, a timer testu
  // nie jest zegarem audio. Chodzi o wykrycie zlego formatu (mono albo
  // 44,1 kHz dalyby polowe albo 92% tej wartosci), nie o precyzje.
  expect(frames).toBeGreaterThan(FORMAT.sampleRate * 0.7)
  expect(frames).toBeLessThan(FORMAT.sampleRate * 1.3)
})

// Bez tej blokady drugi start() nadpisalby zyjacy std::thread, a to w C++
// znaczy std::terminate — caly proces Electrona ginie bez sladu.
test('drugi start() bez stop() jest odrzucany', () => {
  const capture = new AudioCapture(process.pid)
  capture.start(() => {})

  expect(() => capture.start(() => {})).toThrow(/trwa/i)

  capture.stop()
})

// Uzytkownik przelacza aplikacje w trakcie streamu, wiec para stop()/start()
// musi dzialac w kolko, a nie tylko raz.
test('po stop() da sie wystartowac ponownie', async () => {
  const capture = new AudioCapture(process.pid)

  capture.start(() => {})
  await sleep(200)
  capture.stop()

  let afterResume = 0
  capture.start(() => {
    afterResume += 1
  })
  await sleep(300)
  capture.stop()

  expect(afterResume).toBeGreaterThan(0)
})

test('stop() zatrzymuje naplyw ramek', async () => {
  const capture = new AudioCapture(process.pid)
  let packets = 0

  capture.start(() => {
    packets += 1
  })
  await sleep(300)
  capture.stop()
  const afterStop = packets

  await sleep(300)

  expect(packets).toBe(afterStop)
})

// Zmierzone w aplikacji: po zminimalizowaniu okna zegar 5 ms trwal 15 ms,
// a udostepnianie ekranu spadalo z 57 do 32 kl/s. Odmowa Windows jest cicha,
// wiec bez tego testu zla maska albo rozmiar struktury przeszlyby niezauwazone.
test('Windows 11 przyjmuje prosbe o dokladne zegary', () => {
  expect(keepTimersPrecise()).toBe(true)
})
