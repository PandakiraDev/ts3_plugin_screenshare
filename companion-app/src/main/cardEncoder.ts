import { ipcMain, WebContentsView, type WebContents } from 'electron'
import { existsSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { IPC_CARD_ENCODES } from '@shared/ipc'

/** Plik istnieje, gdy karta kodowała przy ostatnim sprawdzeniu. */
const markerPath = (userDataPath: string): string => join(userDataPath, 'card-encodes.txt')

export function cardEncodedLastTime(userDataPath: string): boolean {
  return existsSync(markerPath(userDataPath))
}

function rememberCard(userDataPath: string, encodes: boolean): void {
  try {
    if (encodes) writeFileSync(markerPath(userDataPath), '')
    else rmSync(markerPath(userDataPath), { force: true })
  } catch {
    // Obraz idzie i bez tego, najwyżej następnym razem wolniej.
  }
}

let running: Promise<boolean | string> | null = null

export function registerCardEncoder(userDataPath: string): void {
  ipcMain.handle(IPC_CARD_ENCODES, () => {
    // Kilku widzów na starcie to kilka pytań naraz, a karta ma limit koderów.
    running ??= check()
      // Odrzucenie doszłoby do okna owinięte komunikatem Electrona.
      .catch((err: Error) => err.message)
      .then((answer) => {
        rememberCard(userDataPath, answer === true)
        return answer
      })
      .finally(() => {
        running = null
      })
    return running
  })
}

/**
 * Sprawdza ukryta strona we własnym procesie, nie okno aplikacji: koder, który
 * nie daje się uruchomić, zatrzymuje w swoim procesie każdy przechwycony obraz.
 */
async function check(): Promise<boolean> {
  const view = new WebContentsView()
  // Sprawna karta odpowiada w ok. 0,2 s, więc 3 s ciszy to już awaria.
  const silence = new Promise<never>((_resolve, reject) =>
    setTimeout(() => reject(new Error('brak odpowiedzi przez 3 s')), 3_000)
  )
  try {
    return await Promise.race([encodeOnPage(view.webContents), silence])
  } finally {
    view.webContents.close()
  }
}

async function encodeOnPage(page: WebContents): Promise<boolean> {
  // Pusta strona, ale z adresem: bez niego przeglądarka nie daje kodera.
  await page.loadURL('data:text/html,', { baseURLForDataURL: 'https://localhost/' })
  // Electron gubi treść DOMException, więc powód przenosi zwykły `Error`.
  return page.executeJavaScript(
    `(${encodeFewFrames})().catch((err) => { throw new Error(err.message) })`
  )
}

/**
 * Prawdziwe kodowanie, nie deklaracja: niektóre AMD przyjmują klatki i nic nie
 * oddają. Idzie na stronę jako tekst, więc nie może sięgać po nic spoza siebie.
 */
async function encodeFewFrames(): Promise<boolean> {
  const config: VideoEncoderConfig = {
    codec: 'avc1.640034',
    width: 1920,
    height: 1080,
    framerate: 30,
    bitrate: 8_000_000,
    hardwareAcceleration: 'prefer-hardware',
    latencyMode: 'realtime'
  }
  if (!(await VideoEncoder.isConfigSupported(config)).supported) return false
  return new Promise((resolve, reject) => {
    const encoder = new VideoEncoder({ output: () => resolve(true), error: reject })
    encoder.configure(config)
    // Klatki z pamięci, nie z płótna: ono czeka na tę samą kartę i zawiesiłoby sprawdzenie.
    const pixels = new Uint8Array((1920 * 1080 * 3) / 2)
    for (let n = 0; n < 10; n++) {
      const timestamp = n * 33_333
      encoder.encode(
        new VideoFrame(pixels, { format: 'NV12', codedWidth: 1920, codedHeight: 1080, timestamp })
      )
    }
  })
}
