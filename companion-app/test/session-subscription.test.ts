import { beforeEach, expect, test, vi } from 'vitest'
import type { JoinResult, SignalingClient } from '../src/renderer/signaling/SignalingClient'
import { LobbySession, type LobbyCallbacks } from '../src/renderer/webrtc/session'
import type { StreamKind, StreamRef } from '../src/shared/types'

/*
 * Rezygnacja z odbioru i powrót do niego, widziane od strony sygnalizacji.
 *
 * Treść wiadomości ma własny plik (`signal-compat.test.ts`) — tutaj pilnujemy
 * czegoś innego: że sesja TEJ treści rzeczywiście używa. Czysta funkcja może
 * być poprawna i nieużywana, a wtedy warunek zgodności wstecz nie dotyczyłby
 * niczego, co naprawdę leci do sieci.
 *
 * Testy chodzą w gołym Node, który nie ma `RTCPeerConnection`. Część z nich
 * i tak nie tworzy połączeń; te, które muszą, podstawiają atrapę
 * `FakeConnection` niżej.
 */

/*
 * Karta graficzna odpowiada na zawołanie testu; prawdziwe pytanie ma własny
 * plik (`card-encoder.test.ts`). Domyślnie nie ma kodera, jak goły Node.
 */
const cardEncodesH264 = vi.hoisted(() => vi.fn<() => Promise<boolean>>())
vi.mock('../src/renderer/webrtc/cardEncoder', () => ({ cardEncodesH264 }))
beforeEach(() => {
  cardEncodesH264.mockReset().mockResolvedValue(false)
})

/** Dwa wpisy z `RTCRtpSender.getCapabilities('video')` Electrona 45, w tej kolejności. */
const VP8 = { clockRate: 90000, mimeType: 'video/VP8' }
const HIGH = {
  clockRate: 90000,
  mimeType: 'video/H264',
  sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032'
}

type Listener = (...args: never[]) => void

interface Harness {
  session: LobbySession
  /** Co poszło do sygnalizacji, w kolejności wysyłki. */
  sent: { to: string; payload: Record<string, unknown> }[]
  /** Rodzaje strumieni zgłoszone serwerowi, w kolejności. */
  announced: StreamKind[]
  /** Udaje zdarzenie od serwera sygnalizacyjnego. */
  fire: (event: string, ...args: unknown[]) => void
}

const NO_CALLBACKS: LobbyCallbacks = {
  onRemoteStream: () => {},
  onStreamersChange: () => {},
  onViewersChange: () => {},
  onPeersChange: () => {},
  onError: () => {},
  onUnreachableChange: () => {},
  onViewerQualityChange: () => {}
}

/** Michał nadaje ekran, my tylko patrzymy. */
const JOINED: JoinResult = {
  peerId: 'ja',
  displayName: 'Ja',
  peers: [{ peerId: 'michal', displayName: 'Michał' }],
  streams: [{ peerId: 'michal', kind: 'screen' }]
}

/**
 * Michał nadaje ekran ORAZ kamerę. Konfiguracja celowo wspierana (patrz
 * `src/shared/tileLayout.ts`: „Ta sama osoba nadająca ekran i kamerę ma DWA
 * klucze i to jest celowe") i jedyna, w której widać, czy operacja na jednym
 * rodzaju nie rusza drugiego. Przy atrapie z jednym strumieniem każda ścieżka
 * rodzaju mogła być zepsuta i test by tego nie zauważył.
 */
const JOINED_BOTH: JoinResult = {
  peerId: 'ja',
  displayName: 'Ja',
  peers: [{ peerId: 'michal', displayName: 'Michał' }],
  streams: [
    { peerId: 'michal', kind: 'screen' },
    { peerId: 'michal', kind: 'camera' }
  ]
}

function harness(
  callbacks: Partial<LobbyCallbacks> = {},
  joined: JoinResult = JOINED,
  previous?: LobbySession
): Harness {
  const listeners = new Map<string, Listener[]>()
  const sent: Harness['sent'] = []
  const announced: StreamKind[] = []
  const signaling = {
    on(event: string, listener: Listener): void {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
    },
    signal(to: string, payload: unknown): void {
      sent.push({ to, payload: payload as Record<string, unknown> })
    },
    startStream(kind: StreamKind): Promise<void> {
      announced.push(kind)
      return Promise.resolve()
    },
    /** Nigdy nie odpowiada — jak serwer, z którym właśnie urwało się połączenie. */
    stopStream(): Promise<void> {
      return new Promise(() => {})
    }
  }
  const session = new LobbySession(
    signaling as unknown as SignalingClient,
    { ...NO_CALLBACKS, ...callbacks },
    previous
  )
  session.begin(joined)
  return {
    session,
    sent,
    announced,
    fire: (event, ...args) => {
      for (const listener of listeners.get(event) ?? []) {
        ;(listener as (...rest: unknown[]) => void)(...args)
      }
    }
  }
}

test('rezygnacja idzie do nadawcy i NIE MA pola `stream`', () => {
  const { session, sent } = harness()
  session.unsubscribeFrom('michal', 'screen')
  expect(sent).toHaveLength(1)
  expect(sent[0]?.to).toBe('michal')
  // `toStrictEqual`, nie `toEqual`: `toEqual` IGNORUJE pola o wartości
  // `undefined`, więc przepuściłby dołożone `candidate: undefined` — czyli
  // dokładnie ten kształt, którego stara ścieżka ICE boi się najbardziej.
  expect(sent[0]?.payload).toStrictEqual({ kind: 'unsubscribe', streamKind: 'screen' })
  // Osobna asercja mówi wprost, o co w tym kształcie chodzi: pole `stream`
  // zepsułoby odbiór u starszych wersji.
  expect('stream' in (sent[0]?.payload ?? {})).toBe(false)
})

test('powrót do odbioru prosi nadawcę o ofertę', () => {
  const { session, sent } = harness()
  session.subscribeTo('michal', 'camera')
  expect(sent).toStrictEqual([
    { to: 'michal', payload: { kind: 'subscribe', streamKind: 'camera' } }
  ])
})

test('powrót do odbioru po wyjściu osoby nie wysyła nic', () => {
  // Osoba mogła wyjść między ukryciem i odkryciem — wtedy nie ma kogo prosić.
  // Wyjście idzie PRAWDZIWYM zdarzeniem `peer-left`, nie dłubaniem
  // w prywatnych polach, żeby test potwierdzał więcej niż to, co sam ustawił.
  const { session, sent, fire } = harness()
  fire('peer-left', 'michal')
  session.subscribeTo('michal', 'screen')
  expect(sent).toStrictEqual([])
})

test('rezygnacja po wyjściu osoby nie wysyła nic', () => {
  // Druga strona tego samego wyścigu: kliknięcie w krzyżyk może dojść już po
  // tym, jak osoba wyszła, a widok jeszcze tego nie pokazał.
  const { session, sent, fire } = harness()
  fire('peer-left', 'michal')
  session.unsubscribeFrom('michal', 'screen')
  expect(sent).toStrictEqual([])
})

test('prośba o powrót od widza nie daje oferty, gdy nic nie nadajemy', async () => {
  // `onSignal` celowo nie powtarza warunków `callPeer`. Ten test potwierdza,
  // że garda w `callPeer` naprawdę ich pilnuje: nie wysyłamy oferty na
  // strumień, którego nie mamy.
  const { sent, fire } = harness()
  fire('signal', 'michal', { kind: 'subscribe', streamKind: 'screen' })
  // `onSignal` jest asynchroniczne — bez oddania pętli zdarzeń test
  // przechodziłby na pusto, zanim cokolwiek miałoby szansę się wysłać.
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(sent).toStrictEqual([])
})

/**
 * Najmniejsza atrapa `RTCPeerConnection`, jaką przechodzą ścieżki używane
 * w tym pliku: nadawanie (`callPeer` plus `createOutgoing`) i przyjęcie
 * oferty (`ensureIncoming` plus `onSignal`, stąd `createAnswer`
 * i `setRemoteDescription`). W gołym Node wywraca się WYKONANIE
 * `new RTCPeerConnection`, nie import `session.ts` — i bez tej atrapy nie da
 * się sprawdzić rzeczy najważniejszej w tym zadaniu: że rezygnacja naprawdę
 * zwija nadawanie, a powrót naprawdę je odtwarza. Atrapa nie udaje
 * negocjacji, tylko oddaje sterowanie z powrotem do sesji.
 *
 * Nasłuchy zapisuje i da się je odpalić (`emit`), a `connectionState` ustawia
 * test — bez tego nie dałoby się wywołać awarii połączenia, a więc sprawdzić,
 * że rezygnacja ją po sobie sprząta.
 */
class FakeConnection {
  static readonly all: FakeConnection[] = []
  /** Powód, dla którego przeglądarka odrzuca kolejność kodeków; `null` = przyjmuje. */
  static codecRefusal: string | null = null
  closed = false
  connectionState: RTCPeerConnectionState = 'new'
  signalingState: RTCSignalingState = 'stable'
  /** Po jednym na ścieżkę. `codecs === null` znaczy: kolejność przeglądarki. */
  readonly transceivers: FakeTransceiver[] = []
  /** Opis od drugiej strony w postaci, w jakiej dostała go przeglądarka. */
  remoteSdp: string | undefined
  private readonly listeners = new Map<string, ((event: unknown) => void)[]>()

  constructor() {
    FakeConnection.all.push(this)
  }

  addTrack(track: MediaStreamTrack): RTCRtpSender {
    const transceiver = new FakeTransceiver(track)
    this.transceivers.push(transceiver)
    return transceiver.sender
  }

  getTransceivers(): FakeTransceiver[] {
    return this.transceivers
  }

  getSenders(): RTCRtpSender[] {
    return this.transceivers.map((transceiver) => transceiver.sender)
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener])
  }

  /** Odpala nasłuchy tak, jak zrobiłaby to przeglądarka. */
  emit(type: string, event: unknown = {}): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event)
  }

  createOffer(): Promise<RTCSessionDescriptionInit> {
    if (this.closed) return Promise.reject(new DOMException('zamknięte', 'InvalidStateError'))
    return Promise.resolve({ type: 'offer', sdp: 'sdp-atrapa' })
  }

  createAnswer(): Promise<RTCSessionDescriptionInit> {
    return Promise.resolve({ type: 'answer', sdp: 'sdp-odpowiedz' })
  }

  setRemoteDescription(description: RTCSessionDescriptionInit): Promise<void> {
    this.remoteSdp = description.sdp
    return Promise.resolve()
  }

  setLocalDescription(): Promise<void> {
    return Promise.resolve()
  }

  close(): void {
    this.closed = true
    // Jak w WebRTC 1.0: stan `closed` BEZ zdarzenia `connectionstatechange`.
    // Dlatego po rezygnacji nasłuch milczy i sprzątać musi sama sesja.
    this.connectionState = 'closed'
    this.signalingState = 'closed'
  }
}

/** Jak w Electronie 45: kodeki obrazu na ścieżce dźwięku to wyjątek. */
class FakeTransceiver {
  codecs: unknown[] | null = null
  /** Ostatnie ustawienia wysyłania, które dostał nadajnik. */
  parameters: RTCRtpSendParameters | null = null
  readonly sender: RTCRtpSender

  constructor(track: MediaStreamTrack) {
    this.sender = {
      track,
      getParameters: () => ({ encodings: [{}] }),
      setParameters: (parameters: RTCRtpSendParameters) => {
        this.parameters = parameters
        return Promise.resolve()
      },
      replaceTrack: (next: MediaStreamTrack) => {
        Object.assign(this.sender, { track: next })
        return Promise.resolve()
      }
    } as unknown as RTCRtpSender
  }

  setCodecPreferences(codecs: unknown[]): void {
    if (this.sender.track?.kind !== 'video' || FakeConnection.codecRefusal !== null) {
      throw new DOMException(FakeConnection.codecRefusal ?? 'zły kodek', 'InvalidModificationError')
    }
    this.codecs = codecs
  }
}

/** Oddaje pętlę zdarzeń: `callPeer` jest wołane przez `void`, bez czekania. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/** Podstawia atrapę na czas jednego testu i zawsze ją zdejmuje. */
async function withFakeConnections(body: () => Promise<void>): Promise<void> {
  const previous = globalThis.RTCPeerConnection
  const previousSender = globalThis.RTCRtpSender
  globalThis.RTCPeerConnection = FakeConnection as unknown as typeof RTCPeerConnection
  globalThis.RTCRtpSender = {
    getCapabilities: () => ({ codecs: [VP8, HIGH], headerExtensions: [] })
  } as unknown as typeof RTCRtpSender
  FakeConnection.all.length = 0
  FakeConnection.codecRefusal = null
  try {
    await body()
  } finally {
    globalThis.RTCPeerConnection = previous
    globalThis.RTCRtpSender = previousSender
  }
}

/** Jedyne połączenie utworzone w teście; brak oznacza, że test nie dotarł do tworzenia. */
function onlyConnection(): FakeConnection {
  const connection = FakeConnection.all[0]
  if (!connection) throw new Error('Test nie utworzył żadnego połączenia')
  return connection
}

test('rezygnacja widza zwija nadawanie, a jego powrót znów wysyła ofertę', async () => {
  const previous = globalThis.RTCPeerConnection
  globalThis.RTCPeerConnection = FakeConnection as unknown as typeof RTCPeerConnection
  FakeConnection.all.length = 0
  try {
    const { session, sent, fire } = harness()
    const track = { kind: 'video', contentHint: '' }
    const stream = {
      getTracks: () => [track],
      getVideoTracks: () => [track]
    } as unknown as MediaStream

    await session.startStream(stream, 'screen')
    await flush()
    expect(sent).toHaveLength(1)
    expect(sent[0]?.payload['kind']).toBe('offer')
    expect(FakeConnection.all).toHaveLength(1)

    // Widz rezygnuje: nadawanie DO NIEGO ma się zwinąć, bo samo przestanie
    // rysować obraz nie oszczędza ani pasma, ani dekodowania.
    fire('signal', 'michal', { kind: 'unsubscribe', streamKind: 'screen' })
    await flush()
    expect(FakeConnection.all[0]?.closed).toBe(true)
    expect(sent).toHaveLength(1)

    // Widz wraca: dostaje świeżą ofertę, czyli NOWE połączenie. Gdyby
    // rezygnacja nie wyczyściła mapy `outgoing`, garda w `callPeer` uznałaby
    // połączenie za istniejące i oferta nigdy by nie poszła.
    fire('signal', 'michal', { kind: 'subscribe', streamKind: 'screen' })
    await flush()
    expect(sent).toHaveLength(2)
    expect(sent[1]).toStrictEqual({
      to: 'michal',
      payload: { kind: 'offer', sdp: 'sdp-atrapa', owner: 'ja', stream: 'screen' }
    })
    expect(FakeConnection.all).toHaveLength(2)
  } finally {
    globalThis.RTCPeerConnection = previous
  }
})

test('rezygnacja zamyka NASZE połączenie przychodzące i zapomina o nim', async () => {
  const previous = globalThis.RTCPeerConnection
  globalThis.RTCPeerConnection = FakeConnection as unknown as typeof RTCPeerConnection
  FakeConnection.all.length = 0
  try {
    const { session, sent, fire } = harness()

    // Michał nadaje, więc przychodzi od niego oferta i powstaje połączenie
    // przychodzące — dopiero od tego momentu jest co zamykać.
    fire('signal', 'michal', { kind: 'offer', sdp: 'sdp-michala', owner: 'michal', stream: 'screen' })
    await flush()
    const inbound = (): number =>
      session.diagnosticConnections().filter((c) => c.direction === 'inbound').length
    expect(inbound()).toBe(1)
    expect(FakeConnection.all).toHaveLength(1)

    session.unsubscribeFrom('michal', 'screen')
    // Dekodowanie kosztuje po NASZEJ stronie, więc własne połączenie musi
    // zniknąć od razu, nie dopiero kiedy nadawca łaskawie przestanie wysyłać.
    expect(FakeConnection.all[0]?.closed).toBe(true)
    expect(inbound()).toBe(0)
    // A do nadawcy i tak leci prośba, żeby przestał — inaczej pasmo dalej
    // by płynęło.
    expect(sent.at(-1)).toStrictEqual({
      to: 'michal',
      payload: { kind: 'unsubscribe', streamKind: 'screen' }
    })
  } finally {
    globalThis.RTCPeerConnection = previous
  }
})

test('rezygnacja każe interfejsowi zapomnieć o odebranym obrazie', () =>
  withFakeConnections(async () => {
    // Obraz po zamkniętym połączeniu jest martwy. Gdyby interfejs go zachował,
    // odkryty kafelek pokazałby jego ostatnią klatkę, zanim przyjdzie nowa
    // oferta — a od nadawcy, który `subscribe` ignoruje, nie przyjdzie wcale.
    const remote: [string, string, MediaStream | null][] = []
    const { session, fire } = harness({
      onRemoteStream: (peerId, kind, stream) => remote.push([peerId, kind, stream])
    })
    const stream = { id: 'obraz-michala' } as unknown as MediaStream

    fire('signal', 'michal', { kind: 'offer', sdp: 'sdp-michala', owner: 'michal', stream: 'screen' })
    await flush()
    onlyConnection().emit('track', { streams: [stream] })
    // Kontrola: obraz faktycznie doszedł. Bez niej test przeszedłby na pusto,
    // gdyby atrapa nie umiała dostarczyć ścieżki.
    expect(remote).toStrictEqual([['michal', 'screen', stream]])

    session.unsubscribeFrom('michal', 'screen')
    expect(remote).toStrictEqual([
      ['michal', 'screen', stream],
      ['michal', 'screen', null]
    ])
  }))

test('rezygnacja po wyjściu osoby i tak zdejmuje obraz z interfejsu', () => {
  // To nasz własny stan, nie wiadomość do kogoś: sprzątamy go bez względu na to,
  // czy osoba jeszcze jest. `peer-left` zdejmuje tylko pary, które ogłosił
  // serwer (tu ekran), więc kamera, o której rezygnujemy po wyjściu, zostałaby
  // w interfejsie, gdyby zdjęcie stało za strażnikiem `peers.has`.
  const remote: [string, string, MediaStream | null][] = []
  const { session, sent, fire } = harness({
    onRemoteStream: (peerId, kind, stream) => remote.push([peerId, kind, stream])
  })
  fire('peer-left', 'michal')
  expect(remote).toStrictEqual([['michal', 'screen', null]])

  session.unsubscribeFrom('michal', 'camera')
  expect(remote).toStrictEqual([
    ['michal', 'screen', null],
    ['michal', 'camera', null]
  ])
  expect(sent).toStrictEqual([])
})

test('rezygnacja gasi nieaktualne ostrzeżenie o awarii połączenia przychodzącego', () =>
  withFakeConnections(async () => {
    // Ostrzeżenie zapaliło się WCZEŚNIEJ, bo połączenie padło, a dopiero potem
    // widz schował kafelek. `close()` nie emituje `connectionstatechange`,
    // więc nasłuch nie zgasi go sam — gasi je `markReachability(..., false)`
    // w `closeIncoming`. Bez tej linii „Brak połączenia" wisiałoby przy osobie
    // aż do jej wyjścia z kanału.
    const unreachable: string[][] = []
    const { session, fire } = harness({
      onUnreachableChange: (peerIds) => unreachable.push(peerIds)
    })

    fire('signal', 'michal', { kind: 'offer', sdp: 'sdp-michala', owner: 'michal', stream: 'screen' })
    await flush()
    const connection = onlyConnection()
    connection.connectionState = 'failed'
    connection.emit('connectionstatechange')
    // Kontrola: ostrzeżenie faktycznie się zapaliło. Bez niej test przeszedłby
    // na pusto, gdyby atrapa nie umiała wywołać awarii — a wtedy końcowa
    // asercja o pustym zbiorze byłaby prawdziwa z zupełnie innego powodu.
    expect(unreachable).toStrictEqual([['michal']])

    session.unsubscribeFrom('michal', 'screen')
    expect(unreachable).toStrictEqual([['michal'], []])
  }))

test('rezygnacja widza gasi nieaktualne ostrzeżenie o awarii połączenia wychodzącego', () =>
  withFakeConnections(async () => {
    // Lustro poprzedniego testu po stronie nadawcy: `dropOutgoing` ma tę samą
    // linię `markReachability(..., false)` i tę samą lukę — `close()` nie
    // emituje zdarzenia, więc stare ostrzeżenie przy widzu, który właśnie
    // zrezygnował, zostałoby do jego wyjścia z kanału.
    const unreachable: string[][] = []
    const { fire, session } = harness({
      onUnreachableChange: (peerIds) => unreachable.push(peerIds)
    })
    const track = { kind: 'video', contentHint: '' }
    const stream = {
      getTracks: () => [track],
      getVideoTracks: () => [track]
    } as unknown as MediaStream

    await session.startStream(stream, 'screen')
    await flush()
    const connection = onlyConnection()
    connection.connectionState = 'failed'
    connection.emit('connectionstatechange')
    // Kontrola, jak wyżej: ostrzeżenie musi się najpierw zapalić.
    expect(unreachable).toStrictEqual([['michal']])

    fire('signal', 'michal', { kind: 'unsubscribe', streamKind: 'screen' })
    await flush()
    expect(unreachable).toStrictEqual([['michal'], []])
  }))

// --- jedna osoba nadająca OBA rodzaje ------------------------------------

/*
 * Niezmiennik: ekran i kamera to osobne strumienie z osobnymi połączeniami, więc
 * operacja na jednym rodzaju nie ma prawa ruszyć drugiego. Testy wyżej używają
 * atrapy z JEDNYM strumieniem Michała, w której żadna ścieżka rodzaju nie jest
 * sprawdzana — a stawka jest konkretna: jedno kliknięcie krzyżyka gasiłoby dwa
 * kafelki, albo krzyżyk na kamerze kazałby nadawcy wyłączyć ekran.
 */

/** Rodzaje połączeń danego kierunku, w kolejności powstawania. */
function connectionKinds(session: LobbySession, direction: 'inbound' | 'outbound'): string[] {
  return session
    .diagnosticConnections()
    .filter((connection) => connection.direction === direction)
    .map((connection) => connection.kind)
}

/** Atrapa NASZEGO strumienia lokalnego; `hintContent` ustawia `contentHint` na ścieżce. */
function localVideoStream(): MediaStream {
  const track = { kind: 'video', contentHint: '' }
  return {
    getTracks: () => [track],
    getVideoTracks: () => [track]
  } as unknown as MediaStream
}

/** Same wiadomości o odbiorze — oferty i odpowiedzi negocjacji nas tu nie dotyczą. */
function subscriptionMessages(sent: Harness['sent']): Harness['sent'] {
  return sent.filter(
    (message) =>
      message.payload['kind'] === 'unsubscribe' || message.payload['kind'] === 'subscribe'
  )
}

test('rezygnacja z odbioru ekranu nie zamyka kamery tej samej osoby', () =>
  withFakeConnections(async () => {
    const remote: [string, string, MediaStream | null][] = []
    const { session, sent, fire } = harness(
      { onRemoteStream: (peerId, kind, stream) => remote.push([peerId, kind, stream]) },
      JOINED_BOTH
    )

    // Oba strumienie Michała zestawiają się niezależnie: dwie oferty, dwa
    // osobne połączenia przychodzące.
    fire('signal', 'michal', {
      kind: 'offer',
      sdp: 'sdp-ekranu',
      owner: 'michal',
      stream: 'screen'
    })
    fire('signal', 'michal', {
      kind: 'offer',
      sdp: 'sdp-kamery',
      owner: 'michal',
      stream: 'camera'
    })
    await flush()
    // Kontrola: bez dwóch połączeń dalsze asercje byłyby prawdziwe na pusto.
    expect(connectionKinds(session, 'inbound')).toStrictEqual(['screen', 'camera'])

    session.unsubscribeFrom('michal', 'screen')
    // Zostaje DOKŁADNIE kamera — jedno kliknięcie krzyżyka gasi jeden kafelek.
    expect(connectionKinds(session, 'inbound')).toStrictEqual(['camera'])
    // Interfejs zapomina tylko o ekranie; kafelek kamery zachowuje swój obraz.
    expect(remote).toStrictEqual([['michal', 'screen', null]])
    // A do nadawcy idzie jedna wiadomość i tylko o ekranie.
    expect(subscriptionMessages(sent)).toStrictEqual([
      { to: 'michal', payload: { kind: 'unsubscribe', streamKind: 'screen' } }
    ])
  }))

test('rezygnacja z odbioru kamery mówi nadawcy o kamerze, nie o ekranie', () => {
  // Bez atrapy połączeń: nic nie zostało zestawione, a `closeIncoming`
  // nieistniejącego połączenia jest bezpieczne — tu chodzi o samą treść.
  const { session, sent } = harness({}, JOINED_BOTH)
  session.unsubscribeFrom('michal', 'camera')
  expect(sent).toStrictEqual([
    { to: 'michal', payload: { kind: 'unsubscribe', streamKind: 'camera' } }
  ])
})

test('przyjęta rezygnacja widza z ekranu nie zwija nadawanej mu kamery', () =>
  withFakeConnections(async () => {
    // Tu oba rodzaje nadajemy MY: ten jeden widz ma od nas dwa połączenia
    // wychodzące, każde pod własnym `connectionKey`.
    const { session, fire } = harness({}, JOINED_BOTH)
    await session.startStream(localVideoStream(), 'screen')
    await session.startStream(localVideoStream(), 'camera')
    await flush()
    expect(connectionKinds(session, 'outbound')).toStrictEqual(['screen', 'camera'])

    fire('signal', 'michal', { kind: 'unsubscribe', streamKind: 'screen' })
    await flush()
    // Krzyżyk na kafelku ekranu nie może wyłączyć naszej kamery u tego widza.
    expect(connectionKinds(session, 'outbound')).toStrictEqual(['camera'])
  }))

test('powrót widza do kamery daje ofertę na kamerę, nie na ekran', () =>
  withFakeConnections(async () => {
    const { session, sent, fire } = harness({}, JOINED_BOTH)
    await session.startStream(localVideoStream(), 'screen')
    await session.startStream(localVideoStream(), 'camera')
    await flush()
    expect(sent).toHaveLength(2)

    fire('signal', 'michal', { kind: 'unsubscribe', streamKind: 'camera' })
    await flush()
    // Rezygnacja widza niczego nie wysyła — zwija tylko nasze połączenie.
    expect(sent).toHaveLength(2)

    fire('signal', 'michal', { kind: 'subscribe', streamKind: 'camera' })
    await flush()
    // Trzecia wiadomość MUSI się pojawić. Gdyby powrót brał rodzaj skądkolwiek
    // indziej niż z treści prośby, trafiłby w nadal istniejące połączenie
    // ekranu, `callPeer` uznałby je za gotowe i oferta nie poszłaby wcale.
    expect(sent).toHaveLength(3)
    expect(sent[2]).toStrictEqual({
      to: 'michal',
      payload: { kind: 'offer', sdp: 'sdp-atrapa', owner: 'ja', stream: 'camera' }
    })
    expect(connectionKinds(session, 'outbound')).toStrictEqual(['screen', 'camera'])
  }))

test('`setSubscribed` kieruje: `false` to rezygnacja, `true` to powrót', () => {
  // Jedno wejście z interfejsu. Gałąź siedzi w sesji właśnie po to, żeby dało
  // się ją sprawdzić: w hooku jej odwrócenie przechodzi kompilację (oba
  // warianty mają ten sam typ) i cały zestaw testów, a dla człowieka znaczy,
  // że krzyżyk każe nadawcy PRZYSŁAĆ obraz.
  const { session, sent } = harness({}, JOINED_BOTH)
  session.setSubscribed('michal', 'screen', false)
  session.setSubscribed('michal', 'camera', true)
  expect(sent).toStrictEqual([
    { to: 'michal', payload: { kind: 'unsubscribe', streamKind: 'screen' } },
    { to: 'michal', payload: { kind: 'subscribe', streamKind: 'camera' } }
  ])
})

test('prośba o powrót od osoby, która już wyszła, nie daje oferty', () =>
  withFakeConnections(async () => {
    // Strażnik obecności w `callPeer`. Oferta do nieobecnego wraca od serwera
    // błędem `Nieznany peer: …`, a ten — niezaadresowany — trafia
    // w NAJSTARSZE wiszące żądanie i wywraca zupełnie inną operację. Samo
    // sprawdzenie w `subscribeTo` tu nie pomaga: prośba przychodzi z sieci,
    // a nie od naszego widoku.
    const { session, sent, fire } = harness()
    await session.startStream(localVideoStream(), 'screen')
    await flush()
    // Kontrola: nadajemy, więc jest o co prosić.
    expect(sent).toHaveLength(1)

    fire('peer-left', 'michal')
    fire('signal', 'michal', { kind: 'subscribe', streamKind: 'screen' })
    await flush()
    expect(sent).toHaveLength(1)
  }))

// --- odzyskane połączenie --------------------------------------------------

test('po odzyskaniu połączenia nadajemy dalej to, co nadawaliśmy', () =>
  withFakeConnections(async () => {
    const before = harness()
    await before.session.startStream(localVideoStream(), 'screen')
    await flush()

    // Serwer zna nas teraz pod nowym identyfikatorem i nie wie o żadnym naszym strumieniu.
    const streamers: StreamRef[][] = []
    const after = harness(
      { onStreamersChange: (refs) => streamers.push(refs) },
      { ...JOINED, peerId: 'ja-po-powrocie', streams: [] },
      before.session
    )
    before.session.dispose()
    await flush()

    expect(after.announced).toEqual(['screen'])
    expect(after.sent).toStrictEqual([
      {
        to: 'michal',
        payload: { kind: 'offer', sdp: 'sdp-atrapa', owner: 'ja-po-powrocie', stream: 'screen' }
      }
    ])
    // Ani przez chwilę „nie nadaję": interfejs włączyłby wtedy kamerę drugi raz.
    expect(streamers.length).toBeGreaterThan(0)
    for (const refs of streamers) {
      expect(refs).toContainEqual({ peerId: 'ja-po-powrocie', kind: 'screen' })
    }
  }))

test('zakończona transmisja znika od razu, bez czekania na serwer', () =>
  withFakeConnections(async () => {
    // Przy zerwanym połączeniu potwierdzenie nie przyjdzie, a przycisk dalej
    // twierdziłby, że udostępniasz ekran.
    const streamers: StreamRef[][] = []
    const { session, fire } = harness({ onStreamersChange: (refs) => streamers.push(refs) })
    await session.startStream(localVideoStream(), 'screen')
    fire('stream-started', { peerId: 'ja', kind: 'screen' })
    expect(streamers.at(-1)).toContainEqual({ peerId: 'ja', kind: 'screen' })

    void session.stopStream('screen')

    expect(streamers.at(-1)).not.toContainEqual({ peerId: 'ja', kind: 'screen' })
  }))

// --- ekran przez kartę graficzną -------------------------------------------

/** Kodeki, o które sesja poprosiła na każdej ścieżce jedynego połączenia. */
function requestedCodecs(): (unknown[] | null)[] {
  return onlyConnection().transceivers.map((transceiver) => transceiver.codecs)
}

/** Podpowiedź na obrazie, który właśnie bierze jedyny nadajnik. */
function sentHint(): string | undefined {
  return onlyConnection().transceivers[0]?.sender.track?.contentHint
}

/** Rodzaje wysłanych wiadomości, w kolejności. */
function sentKinds(sent: Harness['sent']): unknown[] {
  return sent.map((message) => message.payload['kind'])
}

test('gdy karta koduje, ekran prosi o H.264 High — na ścieżce obrazu, nie dźwięku', () =>
  withFakeConnections(async () => {
    cardEncodesH264.mockResolvedValue(true)
    const { session, sent } = harness()
    const tracks = [{ kind: 'audio' }, { kind: 'video', contentHint: '' }]
    await session.startStream(
      {
        getTracks: () => tracks,
        getVideoTracks: () => tracks.filter((track) => track.kind === 'video')
      } as unknown as MediaStream,
      'screen'
    )
    await flush()
    expect(requestedCodecs()).toEqual([null, [HIGH, VP8]])
    expect(sentKinds(sent)).toEqual(['offer'])
  }))

test('ekran z karty dostaje podpowiedź `motion`, także po podmianie obrazu', () =>
  withFakeConnections(async () => {
    cardEncodesH264.mockResolvedValue(true)
    const { session } = harness()
    await session.startStream(localVideoStream(), 'screen')
    await flush()
    expect(sentHint()).toBe('motion')
    // Widok woła podmianę nie tylko przy zmianie źródła, ale i zaraz po starcie.
    await session.replaceStream(localVideoStream(), 'screen')
    expect(sentHint()).toBe('motion')
  }))

test('bez kodera w karcie ekran idzie jak dotąd', () =>
  withFakeConnections(async () => {
    const errors: string[] = []
    const { session, sent } = harness({ onError: (message) => errors.push(message) })
    await session.startStream(localVideoStream(), 'screen')
    await flush()
    expect(requestedCodecs()).toEqual([null])
    expect(sentHint()).toBe('detail')
    expect(sentKinds(sent)).toEqual(['offer'])
    // Brak kodera to zwykły komputer, a nie awaria do zgłaszania.
    expect(errors).toEqual([])
  }))

test('kamera zostaje przy kodeku przeglądarki, nawet gdy karta koduje', () =>
  withFakeConnections(async () => {
    cardEncodesH264.mockResolvedValue(true)
    const { session, sent } = harness()
    await session.startStream(localVideoStream(), 'camera')
    await flush()
    expect(requestedCodecs()).toEqual([null])
    expect(sentKinds(sent)).toEqual(['offer'])
  }))

test('zawodna karta daje komunikat z powodem, a widz i tak dostaje obraz', () =>
  withFakeConnections(async () => {
    cardEncodesH264.mockRejectedValue(new Error('brak odpowiedzi przez 3 s'))
    const errors: string[] = []
    const { session, sent } = harness({ onError: (message) => errors.push(message) })
    await session.startStream(localVideoStream(), 'screen')
    await flush()
    expect(errors).toEqual([expect.stringContaining('brak odpowiedzi przez 3 s')])
    expect(requestedCodecs()).toEqual([null])
    expect(sentKinds(sent)).toEqual(['offer'])
  }))

test('odrzucona kolejność kodeków nie ginie po cichu i nie blokuje obrazu', () =>
  withFakeConnections(async () => {
    // Dokładnie ten wyjątek dawał Electron 33, a połknięty udawał działanie.
    FakeConnection.codecRefusal = 'invalid codec with name "H264"'
    cardEncodesH264.mockResolvedValue(true)
    const errors: string[] = []
    const { session, sent } = harness({ onError: (message) => errors.push(message) })
    await session.startStream(localVideoStream(), 'screen')
    await flush()
    expect(errors).toEqual([expect.stringContaining('invalid codec with name "H264"')])
    expect(sentKinds(sent)).toEqual(['offer'])
  }))

test('rezygnacja w trakcie sprawdzania karty nie daje oferty ani komunikatu', () =>
  withFakeConnections(async () => {
    // Karta zawodzi już po wyjściu widza: „obraz koduje procesor" byłoby
    // nieprawdą, bo nikomu nic nie wysyłamy.
    let fail: (reason: Error) => void = () => {}
    cardEncodesH264.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)))
    const errors: string[] = []
    const { session, sent, fire } = harness({ onError: (message) => errors.push(message) })
    await session.startStream(localVideoStream(), 'screen')
    await flush()

    fire('signal', 'michal', { kind: 'unsubscribe', streamKind: 'screen' })
    fail(new Error('brak odpowiedzi przez 3 s'))
    await flush()
    expect(onlyConnection().closed).toBe(true)
    expect(sent).toEqual([])
    expect(errors).toEqual([])
  }))

test('rezygnacja i szybki powrót w trakcie sprawdzania dają jedną ofertę', () =>
  withFakeConnections(async () => {
    let answer: (encodes: boolean) => void = () => {}
    cardEncodesH264.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { session, sent, fire } = harness()
    await session.startStream(localVideoStream(), 'screen')
    fire('signal', 'michal', { kind: 'unsubscribe', streamKind: 'screen' })
    fire('signal', 'michal', { kind: 'subscribe', streamKind: 'screen' })
    answer(true)
    await flush()
    // Dwa połączenia, ale tylko drugie żyje i tylko ono może wysłać ofertę.
    expect(FakeConnection.all.map((connection) => connection.closed)).toEqual([true, false])
    expect(sentKinds(sent)).toEqual(['offer'])
  }))

test('wybrana rozdzielczość ekranu idzie do nadajnika, także w trakcie; kamery nie dotyczy', () =>
  withFakeConnections(async () => {
    const sizeLimits = (): unknown[] =>
      FakeConnection.all.map(
        (connection) => connection.transceivers[0]?.parameters?.encodings[0]?.scaleResolutionDownTo
      )
    const { session } = harness({}, JOINED_BOTH)
    await session.startStream(localVideoStream(), 'screen')
    await session.startStream(localVideoStream(), 'camera')
    await flush()
    expect(sizeLimits()).toStrictEqual([{ maxWidth: 1920, maxHeight: 1080 }, undefined])

    await session.setQuality('screen', 8000, 60, { width: 1280, height: 720 })
    await session.setQuality('camera', 2500, 30)
    expect(sizeLimits()).toStrictEqual([{ maxWidth: 1280, maxHeight: 720 }, undefined])
  }))

test('odpowiedź widza każe H.264 zacząć od 2 Mb/s', () =>
  withFakeConnections(async () => {
    const { session, fire } = harness()
    await session.startStream(localVideoStream(), 'screen')
    await flush()
    fire('signal', 'michal', {
      kind: 'answer',
      sdp: 'a=rtpmap:118 H264/90000\r\na=fmtp:118 profile-level-id=64001f\r\n',
      owner: 'ja',
      stream: 'screen'
    })
    await flush()
    expect(onlyConnection().remoteSdp).toBe(
      'a=rtpmap:118 H264/90000\r\na=fmtp:118 profile-level-id=64001f;x-google-start-bitrate=2000\r\n'
    )
  }))
