const CONFIG: VideoEncoderConfig = {
  codec: 'avc1.640034',
  width: 1920,
  height: 1080,
  framerate: 30,
  bitrate: 8_000_000,
  hardwareAcceleration: 'prefer-hardware',
  latencyMode: 'realtime'
}

let running: Promise<boolean> | null = null

/**
 * Czy karta naprawdę koduje H.264: sprawdzone na kilku klatkach, nie na
 * deklaracji. Niektóre AMD przyjmują klatki i nic nie oddają, a zamknięcie
 * połączenia WebRTC z takim koderem wiesza całe okno.
 *
 * `false` znaczy, że karta nie ma kodera; odrzucenie, że ma, ale zawiódł.
 * Wyniku nie pamiętamy, żeby ponowne udostępnianie sprawdziło kartę od nowa.
 */
export function cardEncodesH264(): Promise<boolean> {
  running ??= check().finally(() => {
    running = null
  })
  return running
}

async function check(): Promise<boolean> {
  const { supported } = await answerInTime(VideoEncoder.isConfigSupported(CONFIG))
  if (!supported) return false

  let encoder = undefined as VideoEncoder | undefined
  try {
    await answerInTime(
      new Promise<void>((resolve, reject) => {
        encoder = new VideoEncoder({ output: () => resolve(), error: reject })
        encoder.configure(CONFIG)
        // Klatki z pamięci, nie z płótna: ono czeka na tę samą kartę i zawiesiłoby sprawdzenie.
        const pixels = new Uint8Array((CONFIG.width * CONFIG.height * 3) / 2)
        for (let n = 0; n < 10; n++) {
          const frame = new VideoFrame(pixels, {
            format: 'NV12',
            codedWidth: CONFIG.width,
            codedHeight: CONFIG.height,
            timestamp: n * 33_333
          })
          encoder.encode(frame)
          frame.close()
        }
      })
    )
    return true
  } finally {
    if (encoder && encoder.state !== 'closed') encoder.close()
  }
}

/** Sprawna karta odpowiada w ok. 0,2 s, więc 3 s ciszy to już awaria. */
function answerInTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>
  const silence = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('brak odpowiedzi przez 3 s')), 3_000)
  })
  return Promise.race([work, silence]).finally(() => clearTimeout(timer))
}
