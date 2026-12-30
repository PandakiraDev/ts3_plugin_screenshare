import { ipcMain, MessageChannelMain } from 'electron'
import { IPC_AUDIO_PORT, IPC_AUDIO_START, IPC_AUDIO_STOP } from '@shared/ipc'
import { toOwnBuffer, windowHandleFromSourceId, type AppAudioFormat } from '@shared/audio'

/**
 * Dźwięk wybranej aplikacji — krok 2 z punktu 2 w TODO.
 *
 * Błąd ładowania modułu natywnego zawsze łapiemy: bez zbudowanego `.node`
 * aplikacja ma dalej działać z samym obrazem, a nie paść przy uruchomieniu.
 */

type NativeCapture = {
  start: (onChunk: (chunk: Buffer) => void) => void
  stop: () => void
}

type NativeModule = {
  AudioCapture: new (pid: number) => NativeCapture
  FORMAT: AppAudioFormat
  keepTimersPrecise: () => boolean
  pidForWindow: (handle: number) => number
}

let native: NativeModule | null = null

async function loadNative(): Promise<NativeModule> {
  if (native) return native

  /*
   * Bierzemy `default`, a nie nazwane eksporty. Moduł jest CommonJS, więc przy
   * `import()` Node zgaduje jego nazwane eksporty statycznym lekserem — i robi
   * to niekompletnie: z trójki AudioCapture / FORMAT / pidForWindow rozpoznał
   * dwa pierwsze, a trzeci zostawił tylko w `default`. Efekt był taki, że
   * połowa modułu działała, a `pidForWindow` był `undefined` dopiero
   * w działającej aplikacji.
   */
  const nativeModule = await import('ts3-screenshare-audio')
  const namespace = nativeModule as unknown as { default?: NativeModule }
  native = namespace.default ?? (nativeModule as unknown as NativeModule)
  return native
}

/**
 * Windows 11 spowalnia zegary aplikacji, której okno jest zminimalizowane albo
 * całkiem zasłonięte, np. grą. Udostępnianie ekranu spadało wtedy z 57 do 32 kl/s.
 */
export function keepTimersPrecise(): void {
  loadNative()
    .then((module) => module.keepTimersPrecise())
    .catch(() => {
      /* bez tego udostępnianie działa, tylko wolniej */
    })
}

export function registerAppAudio(): void {
  let capture: NativeCapture | null = null
  let port: Electron.MessagePortMain | null = null

  function stop(): void {
    capture?.stop()
    capture = null
    port?.close()
    port = null
  }

  ipcMain.handle(IPC_AUDIO_START, async (event, sourceId: string): Promise<AppAudioFormat> => {
    // Drugi start bez stopu zostawiłby sierotę: wątek natywny bez odbiorcy.
    stop()

    const { AudioCapture, FORMAT, pidForWindow } = await loadNative()

    // Renderer podaje id źródła, nie PID — mapowanie jest sprawą systemu.
    const handle = windowHandleFromSourceId(sourceId)
    if (handle === null) {
      throw new Error('Dźwięk z jednej aplikacji działa dla okna, nie dla całego ekranu')
    }
    const pid = pidForWindow(handle)
    // Zero znaczy "nie ma takiego okna". Nie wolno tego przepuścić: loopback
    // dla nieistniejącego PID-u nie zgłasza błędu, tylko podaje ciszę.
    if (pid === 0) {
      throw new Error('Nie znalazłem procesu tego okna — mogło się zamknąć')
    }
    const channel = new MessageChannelMain()
    port = channel.port1
    // Przeładowane okno nie zdąży poprosić o stop, a wątek natywny chodziłby dalej.
    port.on('close', () => {
      if (port === channel.port1) stop()
    })
    port.start()

    // Port wędruje do renderera ZANIM ruszy przechwytywanie. Pakiety wysłane
    // przed podpięciem odbiorcy i tak czekają w kolejce portu.
    event.sender.postMessage(IPC_AUDIO_PORT, null, [channel.port2])

    const newCapture = new AudioCapture(pid)
    newCapture.start((chunk) => {
      // Bez listy transferu — Electron przenosi tą drogą tylko porty.
      port?.postMessage(toOwnBuffer(chunk))
    })
    capture = newCapture

    return { sampleRate: FORMAT.sampleRate, channels: FORMAT.channels }
  })

  ipcMain.handle(IPC_AUDIO_STOP, () => stop())
}
