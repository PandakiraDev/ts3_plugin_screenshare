import { SignalingClient, type JoinResult } from './SignalingClient'

/** Odstęp przed kolejną próbą. Rośnie, bo serwer mógł dopiero zacząć wstawać. */
export function reconnectDelayMs(failures: number): number {
  return Math.min(1_000 * 2 ** failures, 15_000)
}

export interface RoomHandlers {
  /** Jesteśmy w pokoju, pierwszy raz albo ponownie. Za każdym razem z nowym `peerId`. */
  onJoined: (signaling: SignalingClient, joined: JoinResult) => void
  /** Połączenie padło już po wejściu; następna próba rusza sama. */
  onLost: () => void
  /** Jedna próba się nie udała; następna rusza sama. */
  onAttemptFailed: (message: string) => void
  /** Serwer odrzucił klucz. Jedyny koniec prób, bo bez człowieka nic się nie zmieni. */
  onBadKey: (message: string) => void
}

/**
 * Wchodzi do pokoju i w nim zostaje: po każdej nieudanej próbie i po każdym
 * zerwaniu próbuje od nowa. Zwraca funkcję, która to kończy.
 *
 * Poza hookiem `useLobby`, bo hooka vitest w gołym Node nie uruchomi, a to
 * jest miejsce, w którym jedna próba zamiast wielu zostawiała ludzi na
 * czerwonym komunikacie do ponownego otwarcia okna.
 */
export function keepConnected(
  url: string,
  join: (signaling: SignalingClient) => Promise<JoinResult>,
  handlers: RoomHandlers,
  delayMs = reconnectDelayMs
): () => void {
  let stopped = false
  let current: SignalingClient | null = null

  void (async () => {
    let failures = 0
    while (!stopped) {
      try {
        const signaling = await SignalingClient.connect(url)
        if (stopped) return signaling.close()
        current = signaling
        // Nasłuch przed `join`: zerwania między wejściem a jego założeniem nikt by nie zauważył.
        const closed = new Promise<void>((resolve) => signaling.on('close', resolve))
        const joined = await join(signaling)
        if (stopped) return
        failures = 0
        handlers.onJoined(signaling, joined)
        await closed
        if (stopped) return
        handlers.onLost()
      } catch (err: unknown) {
        current?.close()
        if (stopped) return
        const message = err instanceof Error ? err.message : String(err)
        if (/klucz/i.test(message)) return handlers.onBadKey(message)
        handlers.onAttemptFailed(message)
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs(failures++)))
    }
  })()

  return () => {
    stopped = true
    current?.close()
  }
}
