import { useCallback, useEffect, useRef, useState } from 'react'
import type { StreamKind, StreamRef } from '../../shared/types'
import type { LaunchOptions } from '../../shared/cli'
import type { FreezeReport } from '@shared/viewerQuality'
import { keepConnected } from '../signaling/keepConnected'
import type { PeerInfo } from '../signaling/SignalingClient'
import {
  LobbySession,
  connectionKey,
  type DiagnosticConnection,
  type LobbyCallbacks
} from '../webrtc/session'

/** Jeden odebrany strumień. Ta sama osoba może mieć tu dwa wpisy: ekran i kamerę. */
export interface RemoteStream {
  peerId: string
  kind: StreamKind
  stream: MediaStream
}

/** Jeden kafelek siatki — gotowy do wyrenderowania, bez dalszych obliczeń w JSX. */
export interface Tile {
  /** `connectionKey`: jednoznaczny nawet wtedy, gdy jedna osoba nadaje oba rodzaje. */
  tileKey: string
  peerId: string
  kind: StreamKind
  stream: MediaStream
  label: string
  isMe: boolean
}

/**
 * Kamera to domyślny widok osoby, więc nie potrzebuje dopisku — ekran tak,
 * bo inaczej dwa kafelki tej samej osoby byłyby nie do rozróżnienia.
 */
export function tileLabel(name: string, kind: StreamKind): string {
  return kind === 'screen' ? `${name} — ekran` : name
}

/**
 * Układa siatkę: najpierw nasze własne strumienie, potem cudze w kolejności
 * napływania. Własny obraz bierzemy z lokalnego capture, a nie z sieci — do
 * samych siebie nic nie wysyłamy.
 */
export function buildTiles(
  own: { kind: StreamKind; stream: MediaStream }[],
  remote: Iterable<RemoteStream>,
  me: PeerInfo | null,
  peers: PeerInfo[]
): Tile[] {
  const tiles: Tile[] = []

  // Bez własnego wpisu nie ma czym podpisać kafelka ani czym go zakluczować.
  if (me) {
    for (const { kind, stream } of own) {
      tiles.push({
        tileKey: connectionKey(me.peerId, kind),
        peerId: me.peerId,
        kind,
        stream,
        label: tileLabel(me.displayName, kind),
        isMe: true
      })
    }
  }

  for (const { peerId, kind, stream } of remote) {
    const name = peers.find((p) => p.peerId === peerId)?.displayName ?? 'Uczestnik'
    tiles.push({
      tileKey: connectionKey(peerId, kind),
      peerId,
      kind,
      stream,
      label: tileLabel(name, kind),
      isMe: false
    })
  }

  return tiles
}

/**
 * Wyrzuca strumienie osób, których nie ma już w pokoju. Odejście osoby musi
 * zabrać WSZYSTKIE jej strumienie, nie jeden — po wyjściu kogoś z ekranem
 * i kamerą naraz zostałby osierocony kafelek, którego nic już nie odświeży.
 *
 * Bez zmian zwraca tę samą mapę: nowa referencja przy każdym zdarzeniu
 * o uczestnikach przerysowywałaby całą siatkę, więc wideo by mrugało.
 */
export function pruneAbsent(
  streams: Map<string, RemoteStream>,
  present: Iterable<string>
): Map<string, RemoteStream> {
  const presentSet = new Set(present)
  const kept = [...streams].filter(([, entry]) => presentSet.has(entry.peerId))
  if (kept.length === streams.size) return streams
  return new Map(kept)
}

export interface LobbyState {
  /** Stanu „błąd" nie ma: nieudana próba to dalej łączenie, bo następna rusza sama. */
  connection: 'connecting' | 'ready' | 'bad-key'
  /** Rodzaje, które nadajemy MY. Ekran i kamera są niezależne — mogą być oba. */
  myStreamKinds: StreamKind[]
  /** Wszystkie nadawane strumienie w pokoju, łącznie z naszymi. */
  streams: StreamRef[]
  /** connectionKey(peerId, kind) -> odebrany obraz. Jedna osoba może mieć dwa wpisy. */
  remoteStreams: Map<string, RemoteStream>
  /** Kto nas aktualnie ogląda. Licznik w nagłówku bierze się z długości. */
  viewerPeerIds: string[]
  /** Ostatni raport od każdego widza wraz z czasem odbioru. */
  viewerQuality: Map<string, { report: FreezeReport; receivedAt: number }>
  /** Pozostali uczestnicy pokoju (bez nas). */
  peers: PeerInfo[]
  /** Nasz własny wpis na liście. */
  me: PeerInfo | null
  error: string | null
  /** peerId osób, z którymi połączenie padło. Puste = wszystko w porządku. */
  unreachablePeerIds: string[]
  /**
   * Czy straciliśmy połączenie z serwerem już PO wejściu do pokoju i jeszcze go
   * nie odzyskaliśmy. `connection` zostaje wtedy `ready`: lista i obraz są dalej
   * na ekranie, bo wideo idzie bezpośrednio między ludźmi.
   */
  signalingClosed: boolean
  /**
   * Kiedy ruszyła bieżąca próba połączenia; null gdy nie łączymy.
   * Po tym liczy się, jak długo czekamy na budzący się serwer.
   */
  connectingSince: number | null
}

const INITIAL: LobbyState = {
  connection: 'connecting',
  myStreamKinds: [],
  streams: [],
  remoteStreams: new Map(),
  viewerPeerIds: [],
  viewerQuality: new Map(),
  peers: [],
  me: null,
  error: null,
  unreachablePeerIds: [],
  signalingClosed: false,
  connectingSince: null
}

export interface Lobby {
  state: LobbyState
  /** Zgłasza nadawanie danego rodzaju i przy powodzeniu zaczyna wysyłać obraz. */
  startStream: (stream: MediaStream, kind: StreamKind) => Promise<void>
  stopStream: (kind: StreamKind) => Promise<void>
  replaceStream: (stream: MediaStream, kind: StreamKind) => void
  /** Bitrate i limit FPS danego rodzaju — działa też w trakcie nadawania, bez renegocjacji. */
  applyQuality: (
    kind: StreamKind,
    bitrateKbps: number,
    fps: number,
    maxSize?: { width: number; height: number }
  ) => void
  /** Czy któryś z naszych nadajników jest duszony przez pasmo — odczyt na żądanie. */
  uplinkLimited: () => Promise<boolean>
  /** Wysyła nadającym raport o tym, jak nam dochodzi ich obraz. */
  reportQualityToStreamers: () => Promise<void>
  /**
   * Połączenia do odczytu statystyk. Metoda, nie stan: statystyki czytamy na
   * żądanie raz na sekundę, a trzymanie ich w stanie Reacta kazałoby
   * przerysowywać interfejs przy każdej próbce.
   */
  diagnosticConnections: () => DiagnosticConnection[]
  /**
   * Włącza i wyłącza odbiór pojedynczego strumienia.
   *
   * Metoda, nie stan: to rozkaz do sesji WebRTC, a nie dana do wyrenderowania.
   */
  setStreamSubscribed: (peerId: string, kind: StreamKind, subscribed: boolean) => void
}

/**
 * Utrzymuje połączenie z pokojem kanału TS3. Peer wchodzi jako zwykły
 * uczestnik: od razu widzi cudzy obraz, jeśli ktoś nadaje, i w każdej chwili
 * może sam zacząć — bez restartu aplikacji i bez wyboru trybu na starcie.
 */
export function useLobby(options: LaunchOptions, apiKeyVersion = 0): Lobby {
  const [state, setState] = useState<LobbyState>(INITIAL)
  const sessionRef = useRef<LobbySession | null>(null)
  const myPeerIdRef = useRef<string | null>(null)

  useEffect(() => {
    const { roomId } = options
    if (!roomId) return

    setState((current) => ({
      ...current,
      connection: 'connecting',
      connectingSince: Date.now(),
      error: null
    }))

    const callbacks: LobbyCallbacks = {
      onRemoteStream: (peerId, kind, stream) => {
        setState((current) => {
          // Nowa mapa, nie mutacja: React porownuje referencje.
          const remoteStreams = new Map(current.remoteStreams)
          const key = connectionKey(peerId, kind)
          // null = koniec TEGO strumienia; drugi strumien tej samej osoby zostaje.
          if (stream) remoteStreams.set(key, { peerId, kind, stream })
          else remoteStreams.delete(key)
          return { ...current, remoteStreams }
        })
      },
      onStreamersChange: (streams) => {
        setState((current) => ({
          ...current,
          streams,
          // Serwer rozglasza tez nasze wlasne start/stop-stream.
          myStreamKinds: streams.filter((s) => s.peerId === myPeerIdRef.current).map((s) => s.kind)
        }))
      },
      onPeersChange: (peers) =>
        setState((current) => ({
          ...current,
          peers,
          // Lista uczestnikow jest jedynym miejscem, w ktorym widac odejscie
          // osoby w calosci — po niej sprzatamy oba jej strumienie naraz.
          remoteStreams: pruneAbsent(
            current.remoteStreams,
            peers.map((p) => p.peerId)
          )
        })),
      onViewersChange: (peerIds) => setState((current) => ({ ...current, viewerPeerIds: peerIds })),
      onError: (message) => setState((current) => ({ ...current, error: message })),
      onUnreachableChange: (peerIds) =>
        setState((current) => ({ ...current, unreachablePeerIds: peerIds })),
      onViewerQualityChange: (peerId, report) =>
        setState((current) => {
          // Nowa mapa, nie mutacja: React porównuje referencje.
          const viewerQuality = new Map(current.viewerQuality)
          viewerQuality.set(peerId, { report, receivedAt: Date.now() })
          return { ...current, viewerQuality }
        })
    }

    const leave = keepConnected(
      options.signalingUrl,
      async (signaling) =>
        signaling.join(roomId, options.displayName, await window.companion.getApiKey()),
      {
        onJoined: (signaling, joined) => {
          // Stara sesja żyła do tej chwili celowo: obraz idzie bezpośrednio
          // między ludźmi, więc zerwanie z serwerem go nie przerwało.
          const session = new LobbySession(signaling, callbacks, sessionRef.current)
          sessionRef.current?.dispose()
          sessionRef.current = session
          myPeerIdRef.current = joined.peerId
          setState((current) => ({
            ...current,
            connection: 'ready',
            connectingSince: null,
            error: null,
            signalingClosed: false,
            me: { peerId: joined.peerId, displayName: joined.displayName },
            // Obraz po starych połączeniach jest martwy, nowy przyjdzie z nowymi ofertami.
            remoteStreams: new Map(),
            viewerQuality: new Map()
          }))
          session.begin(joined)
        },
        onLost: () => setState((current) => ({ ...current, signalingClosed: true })),
        onAttemptFailed: (message) => setState((current) => ({ ...current, error: message })),
        onBadKey: (message) => {
          // Klucz mógł przestać działać w trakcie pokoju. Bez zamknięcia sesji
          // ekran szedłby dalej do widzów zza pytania o klucz.
          sessionRef.current?.dispose()
          sessionRef.current = null
          setState((current) => ({
            ...INITIAL,
            connection: 'bad-key',
            error: message,
            signalingClosed: current.signalingClosed
          }))
        }
      }
    )

    // Zamknięcie i przeładowanie okna nie odmontowuje Reacta.
    window.addEventListener('pagehide', leave)

    return () => {
      window.removeEventListener('pagehide', leave)
      leave()
      sessionRef.current?.dispose()
      sessionRef.current = null
    }
    // apiKeyVersion w zaleznosciach: zapisanie nowego klucza ma ponowic
    // polaczenie, a nie czekac na restart aplikacji.
  }, [options.roomId, options.signalingUrl, options.displayName, apiKeyVersion])

  const startStream = useCallback(
    async (stream: MediaStream, kind: StreamKind): Promise<void> => {
      const session = sessionRef.current
      if (!session) throw new Error('Brak połączenia z serwerem')

      // Zgloszenie u serwera i start wysylania siedza razem w
      // LobbySession.startStream — patrz jej komentarz co do kolejnosci.
      // Stan `myStreamKinds` przyjdzie z rozgloszenia stream-started, wiec nie
      // ustawiamy go tu na zapas: serwer moze zgloszenie odrzucic.
      await session.startStream(stream, kind)
      setState((current) => ({ ...current, error: null }))
    },
    []
  )

  const stopStream = useCallback(async (kind: StreamKind): Promise<void> => {
    await sessionRef.current?.stopStream(kind)
  }, [])

  const replaceStream = useCallback((stream: MediaStream, kind: StreamKind): void => {
    void sessionRef.current?.replaceStream(stream, kind)
  }, [])

  const applyQuality = useCallback<Lobby['applyQuality']>(
    (kind, bitrateKbps, fps, maxSize) => {
      void sessionRef.current?.setQuality(kind, bitrateKbps, fps, maxSize)
    },
    []
  )

  const uplinkLimited = useCallback(async (): Promise<boolean> => {
    // Brak sesji = nie nadajemy, więc nie ma czego dusić.
    return sessionRef.current?.uplinkLimited() ?? false
  }, [])

  const reportQualityToStreamers = useCallback(async (): Promise<void> => {
    // Brak sesji = nikogo nie oglądamy, więc nie ma o czym raportować.
    await sessionRef.current?.reportQualityToStreamers()
  }, [])

  // useCallback, a nie goła funkcja w zwracanym obiekcie: hook diagnostyczny
  // trzyma tę referencję w zależnościach efektu, a nowa przy każdym renderze
  // restartowałaby jego zegar przy każdym przerysowaniu lobby.
  const diagnosticConnections = useCallback(
    (): DiagnosticConnection[] => sessionRef.current?.diagnosticConnections() ?? [],
    []
  )

  const setStreamSubscribed = useCallback(
    (peerId: string, kind: StreamKind, subscribed: boolean): void => {
      // Sam przekaz, bez gałęzi. Rozstrzygnięcie „rezygnacja czy powrót" siedzi
      // w `LobbySession.setSubscribed`, bo tylko tam da się je sprawdzić
      // testem — vitest chodzi w gołym Node, bez jsdom, więc tego hooka nikt
      // nie wywoła. Tu zostaje jedna rzecz: brak sesji = nic nie odbieramy,
      // więc nie ma z czego rezygnować ani do czego wracać.
      sessionRef.current?.setSubscribed(peerId, kind, subscribed)
    },
    []
  )

  return {
    state,
    startStream,
    stopStream,
    replaceStream,
    applyQuality,
    uplinkLimited,
    reportQualityToStreamers,
    diagnosticConnections,
    setStreamSubscribed
  }
}
