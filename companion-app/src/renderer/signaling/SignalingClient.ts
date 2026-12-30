/**
 * Klient serwera sygnalizacyjnego (model lobby). Świadomie nie wie nic
 * o WebRTC — przenosi nieprzezroczysty `payload` w obie strony. Dzięki temu
 * da się go testować w Node (globalny WebSocket), bez uruchamiania Electrona.
 */

import type { StreamKind, StreamRef } from '../../shared/types'

export interface PeerInfo {
  peerId: string
  displayName: string
}

export interface JoinResult {
  peerId: string
  displayName: string
  peers: PeerInfo[]
  /** Wszystkie aktualnie nadawane strumienie w chwili wejścia (ekran i kamera tej
   *  samej osoby to dwa osobne wpisy). Pusta lista = nikt nie nadaje. */
  streams: StreamRef[]
}

type EventMap = {
  'peer-joined': (peer: PeerInfo) => void
  'peer-left': (peerId: string) => void
  'stream-started': (ref: StreamRef) => void
  'stream-stopped': (ref: StreamRef) => void
  signal: (from: string, payload: unknown) => void
  error: (message: string) => void
  close: () => void
}

interface Pending {
  resolve: (value: never) => void
  reject: (err: Error) => void
}

/**
 * Co ile sprawdzamy, czy serwer dalej nas słyszy. Zerwane łącze potrafi nie
 * zamknąć gniazda, więc bez pytania okno wyglądałoby na połączone bez końca.
 *
 * Pytaniem jest zwykła wiadomość, nie ping protokołu: przeglądarka nie daje go
 * wysłać, a darmowy Render usypia usługę po 15 minutach bez wiadomości, także
 * wtedy, gdy ktoś siedzi w lobby (zmierzone 2026-12-30: zerwanie po 15,2 min).
 * Po tym samym pulsie serwer poznaje, że nas już nie ma.
 */
const HEARTBEAT_MS = 20_000

export class SignalingClient {
  private readonly socket: WebSocket
  private readonly listeners = new Map<keyof EventMap, Function[]>()

  /**
   * Żądania czekające na odpowiedź serwera. Serwer nie numeruje wiadomości,
   * więc join rozstrzygamy po typie — naraz wisi tylko jedno takie żądanie,
   * bo UI pozwala dołączyć tylko raz. Start/stop strumienia rozstrzygamy
   * dodatkowo po `kind`: ekran i kamera to niezależne zgłoszenia tej samej
   * osoby i mogą czekać na odpowiedź jednocześnie — pojedyncze pole nadpisałoby
   * wcześniejsze żądanie i jego obietnica nigdy by się nie rozstrzygnęła.
   */
  private pendingJoin: Pending | null = null
  private readonly pendingStart = new Map<StreamKind, Pending>()
  private readonly pendingStop = new Map<StreamKind, Pending>()

  private _peerId: string | null = null
  /** Czy od poprzedniego uderzenia pulsu przyszło cokolwiek od serwera. */
  private heardFromServer = true
  private readonly heartbeat: ReturnType<typeof setInterval>
  private closed = false

  private constructor(socket: WebSocket, heartbeatMs: number) {
    this.socket = socket
    this.socket.addEventListener('message', (event) => {
      this.heardFromServer = true
      this.handle(String((event as MessageEvent).data))
    })
    this.socket.addEventListener('close', () => this.onClosed())
    this.heartbeat = setInterval(() => this.checkServer(), heartbeatMs)
  }

  private checkServer(): void {
    if (!this.heardFromServer) {
      // Nie czekamy na zdarzenie `close`: przy martwym łączu przeglądarka daje
      // je dopiero po własnym limicie, a wiemy już wszystko.
      this.onClosed()
      this.close()
      return
    }
    this.heardFromServer = false
    // Sygnał do samych siebie serwer odsyła, więc działa to także z serwerem
    // sprzed tej zmiany.
    if (this._peerId) this.signal(this._peerId, { kind: 'ping' })
  }

  private onClosed(): void {
    if (this.closed) return
    this.closed = true
    clearInterval(this.heartbeat)
    this._peerId = null
    this.failPending(new Error('Połączenie z serwerem sygnalizacyjnym zerwane'))
    this.emit('close')
  }

  get peerId(): string | null {
    return this._peerId
  }

  /**
   * `timeoutMs` i `heartbeatMs` są parametrami, a nie stałymi, wyłącznie po to,
   * żeby testy nie musiały trwać półtorej minuty. Domyślny limit z zapasem
   * pokrywa zimny start uśpionego Rendera (~kilkadziesiąt sekund).
   */
  static connect(
    url: string,
    timeoutMs = 90_000,
    heartbeatMs = HEARTBEAT_MS
  ): Promise<SignalingClient> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url)

      // Bez tego uśpiony serwer, który przyjmuje połączenie TCP i milczy,
      // zostawia aplikację w „Łączenie z kanałem…" w nieskończoność —
      // zdarzenie 'error' nigdy nie przychodzi.
      //
      // Kolejność ma znaczenie: `socket.close()` na gnieździe wciąż łączącym
      // się (CONNECTING) potrafi synchronicznie odpalić nasz listener 'error'
      // (zaobserwowane w globalnym WebSocket Node 22 na Windows), zanim ta
      // funkcja wróci do kolejnej linii. Obietnicę rozstrzyga tylko pierwsze
      // wywołanie reject/resolve, więc rejectujemy z komunikatem o limicie
      // PRZED zamknięciem gniazda — inaczej użytkownik zawsze zobaczyłby
      // ogólny błąd połączenia zamiast informacji o limicie czasu.
      const timer = setTimeout(() => {
        reject(new Error(`Serwer ${url} nie odpowiada — spróbuj ponownie za chwilę.`))
        socket.close()
      }, timeoutMs)

      socket.addEventListener(
        'open',
        () => {
          clearTimeout(timer)
          resolve(new SignalingClient(socket, heartbeatMs))
        },
        { once: true }
      )
      socket.addEventListener(
        'error',
        () => {
          clearTimeout(timer)
          reject(new Error(`Nie udało się połączyć z ${url}`))
        },
        { once: true }
      )
    })
  }

  on<K extends keyof EventMap>(event: K, listener: EventMap[K]): void {
    const current = this.listeners.get(event) ?? []
    current.push(listener)
    this.listeners.set(event, current)
  }

  private emit<K extends keyof EventMap>(
    event: K,
    ...args: Parameters<EventMap[K]>
  ): void {
    for (const listener of this.listeners.get(event) ?? []) {
      ;(listener as (...a: unknown[]) => void)(...args)
    }
  }

  join(roomId: string, displayName: string | null, apiKey = ''): Promise<JoinResult> {
    return new Promise<JoinResult>((resolve, reject) => {
      this.request({ type: 'join', roomId, displayName, apiKey })
      this.pendingJoin = { resolve: resolve as never, reject }
    })
  }

  /** Zgłasza chęć nadawania danego rodzaju strumienia (ekran albo kamera). */
  startStream(kind: StreamKind): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      this.request({ type: 'start-stream', kind })
      this.pendingStart.set(kind, { resolve: resolve as never, reject })
    })
  }

  /**
   * Zerwane połączenie SPEŁNIA to zgłoszenie, zamiast je odrzucać: serwer sam
   * zdejmuje transmisje rozłączonego, więc nie ma o czym straszyć użytkownika.
   */
  stopStream(kind: StreamKind): Promise<void> {
    if (!this.isOpen) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      this.request({ type: 'stop-stream', kind })
      this.pendingStop.set(kind, { resolve: resolve as never, reject })
    })
  }

  signal(to: string, payload: unknown): void {
    this.send({ type: 'signal', to, payload })
  }

  /** Samo zamknięcie gniazda reszta widziałaby po 10–20 s, tyle trzyma je pośrednik Rendera. */
  close(): void {
    if (this.socket.readyState === WebSocket.OPEN) this.send({ type: 'leave' })
    this.socket.close()
  }

  private send(message: unknown): void {
    this.socket.send(JSON.stringify(message))
  }

  private get isOpen(): boolean {
    return !this.closed && this.socket.readyState === WebSocket.OPEN
  }

  /**
   * Wiadomość, na którą serwer odpowiada. `send()` na zamkniętym gnieździe
   * nie rzuca, tylko gubi treść, więc bez tej odmowy obietnica wisiałaby bez końca.
   */
  private request(message: unknown): void {
    if (!this.isOpen) throw new Error('Brak połączenia z serwerem — trwa ponowne łączenie.')
    this.send(message)
  }

  private failPending(err: Error): void {
    this.pendingJoin?.reject(err)
    for (const pending of this.pendingStart.values()) pending.reject(err)
    // Powód stoi przy `stopStream`.
    for (const pending of this.pendingStop.values()) pending.resolve(undefined as never)
    this.pendingJoin = null
    this.pendingStart.clear()
    this.pendingStop.clear()
  }

  /**
   * Wiadomość `error` nie niesie `kind` — to odrzucenie ramki, nie
   * konkretnego strumienia — więc gdy naraz czeka kilka zgłoszeń (np. start
   * ekranu i kamery), nie da się rozpoznać, którego dotyczy. Serwer i tak
   * odpowiada w kolejności wysyłki, więc bierzemy najstarsze wciąż czekające
   * żądanie. Zdejmujemy TYLKO to jedno — reszta może jeszcze dostać własne,
   * prawidłowe potwierdzenie.
   */
  private takeOldestPending(): Pending | null {
    if (this.pendingJoin) {
      const pending = this.pendingJoin
      this.pendingJoin = null
      return pending
    }
    const startEntry = this.pendingStart.entries().next()
    if (!startEntry.done) {
      this.pendingStart.delete(startEntry.value[0])
      return startEntry.value[1]
    }
    const stopEntry = this.pendingStop.entries().next()
    if (!stopEntry.done) {
      this.pendingStop.delete(stopEntry.value[0])
      return stopEntry.value[1]
    }
    return null
  }

  private handle(raw: string): void {
    let message: { type?: string; [key: string]: unknown }
    try {
      message = JSON.parse(raw)
    } catch {
      this.emit('error', 'Serwer przysłał niepoprawny JSON')
      return
    }

    switch (message['type']) {
      case 'joined': {
        const peerId = message['peerId'] as string
        this._peerId = peerId
        this.pendingJoin?.resolve({
          peerId,
          displayName: message['displayName'] as string,
          peers: message['peers'] as PeerInfo[],
          streams: (message['streams'] as StreamRef[] | undefined) ?? []
        } as never)
        this.pendingJoin = null
        return
      }
      case 'peer-joined':
        this.emit('peer-joined', {
          peerId: message['peerId'] as string,
          displayName: message['displayName'] as string
        })
        return
      case 'peer-left':
        this.emit('peer-left', message['peerId'] as string)
        return
      case 'stream-started': {
        const peerId = message['peerId'] as string
        const kind = message['kind'] as StreamKind
        // Ta sama wiadomość jest potwierdzeniem dla zgłaszającego i zdarzeniem
        // dla reszty pokoju. Rozwiazujemy zadanie DOKLADNIE tego rodzaju co w
        // wiadomości — ekran i kamera moga czekac na odpowiedz jednoczesnie,
        // wiec bez dopasowania po kind potwierdzenie ekranu rozwiazywaloby
        // obietnice kamery (i odwrotnie). Zdarzenie emitujemy TAK CZY OWAK:
        // bez tego wlasne id nigdy nie trafia na liste nadajacych i nadajacy
        // nie widzi ikony przy sobie samym.
        if (peerId === this._peerId) {
          const pending = this.pendingStart.get(kind)
          if (pending) {
            pending.resolve(undefined as never)
            this.pendingStart.delete(kind)
          }
        }
        this.emit('stream-started', { peerId, kind })
        return
      }
      case 'stream-stopped': {
        const peerId = message['peerId'] as string
        const kind = message['kind'] as StreamKind
        if (peerId === this._peerId) {
          const pending = this.pendingStop.get(kind)
          if (pending) {
            pending.resolve(undefined as never)
            this.pendingStop.delete(kind)
          }
        }
        this.emit('stream-stopped', { peerId, kind })
        return
      }
      case 'signal':
        // Odesłany puls (`checkServer`): swoje już zrobił, dochodząc.
        if (message['from'] === this._peerId) return
        this.emit('signal', message['from'] as string, message['payload'])
        return
      case 'error': {
        const text = String(message['message'] ?? 'Nieznany błąd serwera')
        // Błąd tuż po żądaniu to jego odrzucenie (np. "nie udostępniasz
        // kamery"), a nie ogólny błąd — inaczej UI nie wiedziałoby, że
        // żądanie nie wyszło. Wyjątek: odbity SYGNAŁ do kogoś, kto właśnie
        // wyszedł. Nie dotyczy żadnego żądania, a wywracał np. włączaną kamerę.
        const pending = text.startsWith('Nieznany peer') ? null : this.takeOldestPending()
        if (pending) {
          pending.reject(new Error(text))
          return
        }
        this.emit('error', text)
        return
      }
      default:
        this.emit('error', `Nieznany typ wiadomości z serwera: ${String(message['type'])}`)
    }
  }
}
