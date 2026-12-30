import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { parseClientMessage, type ServerMessage, type StreamKind, type StreamRef } from './protocol.js'
import { OpenKeyStore, type KeyStore } from './keys.js'

export interface SignalingServerOptions {
  /** 0 = port efemeryczny (testy). */
  port: number
  /**
   * Skąd brać listę dozwolonych kluczy. Domyślnie wpuszcza wszystkich —
   * brak konfiguracji ma oznaczać "bez autoryzacji", a nie "nikt nie wejdzie".
   */
  keyStore?: KeyStore
  /**
   * Co ile pytać klientów, czy żyją. Parametr istnieje po to, żeby testy nie
   * musiały czekać pół minuty — w produkcji zostaje wartość domyślna.
   */
  heartbeatMs?: number
}

/**
 * Odstęp między rundami pulsu. Wykrycie zajmuje między jedną a dwiema rundami,
 * czyli w najgorszym razie minutę — duch znika sam, bez restartu aplikacji.
 *
 * Przy okazji ruch co 30 s trzyma połączenie otwarte przez pośredniki i NAT-y,
 * które zrywają bezczynne sesje.
 */
const DEFAULT_HEARTBEAT_MS = 30_000

/**
 * Tyle rund bez pulsu od aplikacji znaczy, że jej już nie ma. Wysyła go co 20 s,
 * ale zminimalizowanemu oknu Chromium zwalnia zegary do jednego tyknięcia na minutę.
 */
const MAX_ROUNDS_WITHOUT_PULSE = 5

/**
 * Największe prawdziwe wiadomości to opisy SDP, kilkanaście kB. Domyślne
 * 100 MiB z `ws` pozwalałoby jednej osobie zapchać pamięć wspólnego serwera.
 */
const MAX_MESSAGE_BYTES = 256 * 1024

export interface SignalingServer {
  port: number
  close: () => Promise<void>
}

interface Peer {
  peerId: string
  displayName: string
  roomId: string
  socket: WebSocket
}

function send(socket: WebSocket, message: ServerMessage): void {
  socket.send(JSON.stringify(message))
}

/**
 * Klucz strumienia w pokoju. Jedna osoba moze nadawac ekran i kamere naraz,
 * wiec sam peerId juz nie wystarcza za identyfikator wpisu w zbiorze.
 */
function streamKey(peerId: string, kind: StreamKind): string {
  return `${peerId}:${kind}`
}

function splitKey(key: string): StreamRef {
  const [peerId, kind] = key.split(':')
  return { peerId, kind: kind as StreamKind }
}

export async function startSignalingServer(
  options: SignalingServerOptions
): Promise<SignalingServer> {
  /*
   * Serwer HTTP obok WebSocketa, na tym samym porcie. Potrzebny wyłącznie do
   * health checku hostingu: sam WebSocketServer odpowiada na zwykłe GET
   * kodem 426 (Upgrade Required), a Render/Railway czekają na 200 i po
   * niedoczekaniu ubijają deploy. Przy okazji daje adres do pingowania,
   * gdyby trzeba było powstrzymać usypianie darmowego planu.
   */
  const http = createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('ts3-screenshare signaling: ok')
  })

  const wss = new WebSocketServer({ server: http, maxPayload: MAX_MESSAGE_BYTES })

  /*
   * ws przekazuje dalej błędy serwera HTTP. Bez tego nasłuchu nieudany start
   * (zajęty port) leci jako nieobsłużone zdarzenie i ubija cały proces —
   * zanim zdąży zadziałać obsługa przy http.listen() niżej.
   */
  wss.on('error', () => {
    /* obsługiwane na serwerze HTTP */
  })
  /** peerId -> Peer. Pokój wyciągamy filtrując po roomId. */
  const peers = new Map<string, Peer>()
  /**
   * roomId -> zbiór kluczy `peerId:kind` nadających. Ekran i kamera tej samej
   * osoby to osobne wpisy — wielu nadających (i wiele strumieni na osobę)
   * naraz jest dozwolonych.
   */
  const streamers = new Map<string, Set<string>>()
  /**
   * roomId -> ile razy nadano zastępczą nazwę. Numeruje serwer, nie klient:
   * gdyby każdy numerował u siebie, każdy widziałby inną listę uczestników.
   * Licznik celowo nie maleje przy wyjściu — inaczej dwie osoby w pokoju
   * mogłyby dostać ten sam numer.
   */
  const nameCounters = new Map<string, number>()
  const keyStore: KeyStore = options.keyStore ?? new OpenKeyStore()

  /*
   * Puls. Serwer wykrywał odejście wyłącznie po zdarzeniu zamknięcia gniazda,
   * a to zdarzenie nie zawsze przychodzi: uśpiony laptop, zerwane Wi-Fi albo
   * pośrednik (proxy hostingu, NAT), który trzyma połączenie w górę. Peer
   * zostawał wtedy w pokoju NA ZAWSZE i widniał u wszystkich na liście.
   *
   * Zmierzone przed poprawką: czyste zamknięcie i ubity proces wykrywane po
   * ~60 ms, klient zamrożony za takim pośrednikiem — nigdy.
   *
   * Zbiór trzyma gniazda, które odpowiedziały od ostatniej rundy. WeakSet, bo
   * wpis ma zniknąć razem z gniazdem, bez naszego sprzątania.
   */
  const odpowiedzialy = new WeakSet<WebSocket>()

  /**
   * Rundy od ostatniego pulsu, który wysłała sama aplikacja. Pong nie wystarcza:
   * pośrednik Rendera odpowiada na pingi za klienta, którego już nie ma. Starsze
   * aplikacje pulsu nie wysyłają, więc nigdy tu nie trafiają.
   */
  const roundsSincePulse = new WeakMap<WebSocket, number>()

  const puls = setInterval(() => {
    for (const socket of wss.clients) {
      const rounds = roundsSincePulse.get(socket)
      if (rounds !== undefined) roundsSincePulse.set(socket, rounds + 1)
      if (!odpowiedzialy.has(socket) || (rounds ?? 0) >= MAX_ROUNDS_WITHOUT_PULSE) {
        // Cisza przez pełną rundę. `terminate` wywołuje zdarzenie zamknięcia,
        // więc dalej działa zwykłe sprzątanie: zwolnienie transmisji
        // i rozgłoszenie `peer-left`.
        socket.terminate()
        continue
      }
      odpowiedzialy.delete(socket)
      socket.ping()
    }
  }, options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS)

  // Bez `unref` ten interwał sam utrzymywałby proces przy życiu.
  puls.unref()

  /** Wysyła do wszystkich w pokoju poza wskazanym peerem. */
  function broadcastToRoom(
    roomId: string,
    exceptPeerId: string,
    message: ServerMessage
  ): void {
    for (const peer of peers.values()) {
      if (peer.roomId !== roomId || peer.peerId === exceptPeerId) continue
      send(peer.socket, message)
    }
  }

  /** Zdejmuje jeden strumień (ekran albo kamerę) peera. Zwraca, czy faktycznie nadawał. */
  function releaseStream(peer: Peer, kind: StreamKind): boolean {
    const roomStreamers = streamers.get(peer.roomId)
    if (!roomStreamers || !roomStreamers.delete(streamKey(peer.peerId, kind))) return false
    // Pusty zbiór usuwamy, żeby mapa nie rosła w nieskończoność po pokojach.
    if (roomStreamers.size === 0) streamers.delete(peer.roomId)
    broadcastToRoom(peer.roomId, peer.peerId, {
      type: 'stream-stopped',
      peerId: peer.peerId,
      kind
    })
    return true
  }

  /**
   * Sprząta WSZYSTKIE strumienie peera naraz — wołane przy rozłączeniu, bo
   * zamknięcie okna czy utrata połączenia ubija ekran i kamerę jednocześnie.
   * Zdejmowanie po jednym kluczu (jak w releaseStream) zostawiłoby drugi
   * strumień wiszący w pokoju na zawsze.
   */
  function releaseAllStreams(peer: Peer): void {
    const roomStreamers = streamers.get(peer.roomId)
    if (!roomStreamers) return
    const prefix = `${peer.peerId}:`
    for (const entry of [...roomStreamers]) {
      if (!entry.startsWith(prefix)) continue
      roomStreamers.delete(entry)
      broadcastToRoom(peer.roomId, peer.peerId, {
        type: 'stream-stopped',
        peerId: peer.peerId,
        kind: splitKey(entry).kind
      })
    }
    if (roomStreamers.size === 0) streamers.delete(peer.roomId)
  }

  wss.on('connection', (socket) => {
    let self: Peer | undefined

    // Świeże połączenie wchodzi jako odpowiadające — inaczej pierwsza runda
    // pulsu zerwałaby je, zanim zdąży cokolwiek odesłać.
    odpowiedzialy.add(socket)
    // Odpowiedź na pinga leci automatycznie z warstwy protokołu, po obu
    // stronach — klient nie musi o niej nic wiedzieć.
    socket.on('pong', () => odpowiedzialy.add(socket))

    // Bez tego nasłuchu błąd JEDNEGO gniazda (zepsuta ramka, za duża wiadomość)
    // jest nieobsłużonym zdarzeniem i gasi proces, czyli wszystkie lobby naraz.
    // Sprzątanie robi `close`, które `ws` zgłasza zaraz potem.
    socket.on('error', () => {})

    /** Właściwe wejście do pokoju — wołane dopiero po sprawdzeniu klucza. */
    function joinRoom(roomId: string, requestedName: string | null): void {
      // `close` sprząta tylko ostatnie `self`, więc drugie wejście na tym samym
      // gnieździe zostawiałoby pierwsze w pokoju do restartu serwera.
      if (self) {
        send(socket, { type: 'error', message: 'To połączenie jest już w pokoju' })
        return
      }

      const peerId = randomUUID()
      const roommates = [...peers.values()]
        .filter((peer) => peer.roomId === roomId)
        .map((peer) => ({ peerId: peer.peerId, displayName: peer.displayName }))

      let displayName = requestedName
      if (displayName === null) {
        const next = (nameCounters.get(roomId) ?? 0) + 1
        nameCounters.set(roomId, next)
        displayName = `Użytkownik ${next}`
      }

      self = { peerId, displayName, roomId, socket }
      peers.set(peerId, self)

      send(socket, {
        type: 'joined',
        peerId,
        displayName,
        peers: roommates,
        // Dołączający od razu wie, kogo jest co oglądać — bez tego musiałby
        // czekać na `stream-started`, które już dawno przeszło.
        streams: [...(streamers.get(roomId) ?? [])].map(splitKey)
      })
      broadcastToRoom(roomId, peerId, { type: 'peer-joined', peerId, displayName })
    }

    function handleMessage(raw: string): void {
      const parsed = parseClientMessage(raw)
      if (!parsed.ok) {
        // Zła ramka nie może zabić połączenia — klient ma szansę się poprawić.
        send(socket, { type: 'error', message: parsed.error })
        return
      }
      const message = parsed.message

      if (message.type === 'join') {
        // Autoryzacja PRZED czymkolwiek innym: odrzucony peer nie może trafić
        // do pokoju ani wywołać powiadomienia u pozostałych — inaczej ktoś bez
        // klucza i tak zobaczyłby, kto siedzi w kanale.
        void keyStore
          .isValid(message.apiKey)
          .then((ok) => {
            if (!ok) {
              send(socket, {
                type: 'error',
                message:
                  'Niepoprawny klucz dostępu. Poproś o klucz osobę, która udostępnia serwer.'
              })
              return
            }
            joinRoom(message.roomId, message.displayName)
          })
          .catch(() => {
            send(socket, {
              type: 'error',
              message: 'Nie udało się zweryfikować klucza dostępu. Spróbuj ponownie.'
            })
          })
        return
      }

      if (message.type === 'leave') {
        // Pośrednik Rendera oddaje zamknięcie gniazda dopiero po 10–20 s, więc
        // zrywamy je sami. Resztę robi zwykłe sprzątanie z `close`.
        socket.terminate()
        return
      }

      const sender = self
      if (!sender) {
        send(socket, { type: 'error', message: 'Najpierw dołącz do pokoju' })
        return
      }

      if (message.type === 'start-stream') {
        // Bez limitu: w pokoju może nadawać dowolnie wiele osób naraz, a
        // każda osoba może nadawać ekran i kamerę naraz — to osobne klucze.
        // Set sam pilnuje, żeby ponowne zgłoszenie nie zdublowało wpisu.
        let roomStreamers = streamers.get(sender.roomId)
        if (!roomStreamers) {
          roomStreamers = new Set<string>()
          streamers.set(sender.roomId, roomStreamers)
        }
        roomStreamers.add(streamKey(sender.peerId, message.kind))
        // Potwierdzenie leci też do nadawcy — to jego sygnał, że zgłoszenie
        // przeszło i może zacząć wysyłać oferty.
        send(socket, { type: 'stream-started', peerId: sender.peerId, kind: message.kind })
        broadcastToRoom(sender.roomId, sender.peerId, {
          type: 'stream-started',
          peerId: sender.peerId,
          kind: message.kind
        })
        return
      }

      if (message.type === 'stop-stream') {
        // Bez tego sprawdzenia dowolny widz mógłby zrzucić cudzą transmisję.
        if (!releaseStream(sender, message.kind)) {
          send(socket, {
            type: 'error',
            message: `Nie udostępniasz ${message.kind === 'screen' ? 'ekranu' : 'kamery'}`
          })
          return
        }
        send(socket, { type: 'stream-stopped', peerId: sender.peerId, kind: message.kind })
        return
      }

      const target = peers.get(message.to)
      // Adresat z innego pokoju jest tak samo nieosiągalny jak nieistniejący —
      // pokój jest granicą widoczności i nie zdradzamy, że taki peer istnieje.
      if (!target || target.roomId !== sender.roomId) {
        send(socket, { type: 'error', message: `Nieznany peer: ${message.to}` })
        return
      }
      // Sygnał do samego siebie to puls aplikacji (`SignalingClient.ts`).
      if (target === sender) roundsSincePulse.set(socket, 0)
      send(target.socket, {
        type: 'signal',
        from: sender.peerId,
        payload: message.payload
      })
    }

    // Treść przychodzi z sieci, więc wyjątek przy jej obróbce ma kosztować
    // nadawcę błąd, a nie wszystkich proces.
    socket.on('message', (raw) => {
      try {
        handleMessage(String(raw))
      } catch (err: unknown) {
        console.error('Wiadomość od klienta wywołała wyjątek:', err)
        send(socket, { type: 'error', message: 'Niepoprawna wiadomość' })
      }
    })

    socket.on('close', () => {
      if (!self) return
      peers.delete(self.peerId)
      // Kolejność: najpierw zwolnienie transmisji, potem odejście peera —
      // inaczej zamknięcie okna nadającego zablokowałoby kanał na zawsze.
      releaseAllStreams(self)
      broadcastToRoom(self.roomId, self.peerId, {
        type: 'peer-left',
        peerId: self.peerId
      })
      self = undefined
    })
  })

  // Bez nasłuchu na 'error' nieudany start (najczęściej zajęty port) leciałby
  // jako nieobsłużone zdarzenie: proces wywala stack trace, a `startSignalingServer`
  // nigdy się nie rozwiązuje.
  await new Promise<void>((resolve, reject) => {
    // Handlery PRZED listen(), żeby nie przegapić błędu zgłoszonego od razu.
    http.once('listening', () => resolve())
    http.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        reject(
          new Error(
            `Port ${options.port} jest zajęty — prawdopodobnie serwer sygnalizacyjny ` +
              'już działa. Zamknij tamten proces albo ustaw inny port zmienną PORT.'
          )
        )
        return
      }
      reject(err)
    })
    http.listen(options.port)
  })

  const address = http.address()
  if (address === null || typeof address === 'string') {
    throw new Error('Serwer nie zwrócił portu TCP')
  }

  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        clearInterval(puls)
        for (const peer of peers.values()) peer.socket.terminate()
        wss.close(() => http.close((err) => (err ? reject(err) : resolve())))
      })
  }
}
