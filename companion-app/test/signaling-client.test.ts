import { afterEach, beforeEach, expect, test } from 'vitest'
import { createServer } from 'node:net'
import type { AddressInfo, Socket } from 'node:net'
import { WebSocketServer } from 'ws'
// Prawdziwy serwer z sąsiedniego pakietu — celowo, żeby test wyłapał
// rozjechanie się protokołu między companion-app a signaling-server.
import {
  startSignalingServer,
  type SignalingServer
} from '../../signaling-server/src/server.js'
import { SignalingClient } from '../src/renderer/signaling/SignalingClient'
import type { StreamRef } from '../src/shared/types'

const ROOM = 'c'.repeat(64)

let server: SignalingServer
const clients: SignalingClient[] = []

beforeEach(async () => {
  server = await startSignalingServer({ port: 0 })
})

afterEach(async () => {
  for (const client of clients.splice(0)) client.close()
  await server.close()
})

function track(client: SignalingClient): {
  peersJoined: string[]
  peersLeft: string[]
  streamStarted: StreamRef[]
  streamStopped: StreamRef[]
  signals: { from: string; payload: unknown }[]
  errors: string[]
} {
  const box = {
    peersJoined: [] as string[],
    peersLeft: [] as string[],
    streamStarted: [] as StreamRef[],
    streamStopped: [] as StreamRef[],
    signals: [] as { from: string; payload: unknown }[],
    errors: [] as string[]
  }
  client.on('peer-joined', (peer) => box.peersJoined.push(peer.peerId))
  client.on('peer-left', (peerId) => box.peersLeft.push(peerId))
  client.on('stream-started', (ref) => box.streamStarted.push(ref))
  client.on('stream-stopped', (ref) => box.streamStopped.push(ref))
  client.on('signal', (from, payload) => box.signals.push({ from, payload }))
  client.on('error', (message) => box.errors.push(message))
  return box
}

async function connect(): Promise<SignalingClient> {
  const client = await SignalingClient.connect(`ws://127.0.0.1:${server.port}`)
  clients.push(client)
  return client
}

const settle = (ms = 250): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

test('join zwraca peerId, listę obecnych i informację o nadającym', async () => {
  const client = await connect()

  const joined = await client.join(ROOM, null)

  expect(joined.peerId).toMatch(/^[0-9a-f-]{36}$/)
  expect(joined.peers).toEqual([])
  expect(joined.streams).toEqual([])
})

test('bez nicku serwer nadaje zastępczą nazwę', async () => {
  const client = await connect()

  const joined = await client.join(ROOM, null)

  expect(joined.displayName).toBe('Użytkownik 1')
})

test('nick z TS3 jest przekazywany i wraca w liście u pozostałych', async () => {
  const first = await connect()
  await first.join(ROOM, 'Konrad')

  const second = await connect()
  const joined = await second.join(ROOM, 'Ala')

  expect(joined.displayName).toBe('Ala')
  expect(joined.peers).toEqual([
    { peerId: expect.any(String), displayName: 'Konrad' }
  ])
})

test('dołączający w trakcie transmisji od razu zna nadających', async () => {
  const streamer = await connect()
  const streamerJoined = await streamer.join(ROOM, null)
  await streamer.startStream('screen')

  const latecomer = await connect()
  const joined = await latecomer.join(ROOM, null)

  expect(joined.streams).toEqual([{ peerId: streamerJoined.peerId, kind: 'screen' }])
})

test('klient dostaje powiadomienie o nowym peerze', async () => {
  const first = await connect()
  const box = track(first)
  await first.join(ROOM, null)

  const second = await connect()
  const secondJoined = await second.join(ROOM, null)
  await settle()

  expect(box.peersJoined).toEqual([secondJoined.peerId])
})

test('rozpoczęcie transmisji jest zgłaszane pozostałym', async () => {
  const viewer = await connect()
  const box = track(viewer)
  await viewer.join(ROOM, null)
  const streamer = await connect()
  const streamerJoined = await streamer.join(ROOM, null)

  await streamer.startStream('screen')
  await settle()

  expect(box.streamStarted).toEqual([{ peerId: streamerJoined.peerId, kind: 'screen' }])
})

test('kilka osób może nadawać jednocześnie', async () => {
  // Limit jednego nadającego zniesiony — drugi start-stream ma przejsc.
  const first = await connect()
  await first.join(ROOM, null)
  await first.startStream('screen')

  const second = await connect()
  await second.join(ROOM, null)

  await expect(second.startStream('screen')).resolves.toBeUndefined()
})

test('nadający dostaje zdarzenie także o własnej transmisji', async () => {
  // Bez tego wlasne id nie trafia na liste nadajacych i panel nie pokazuje
  // ikony przy sobie samym.
  const client = await connect()
  const box = track(client)
  const joined = await client.join(ROOM, null)

  await client.startStream('screen')
  await settle()

  expect(box.streamStarted).toContainEqual({ peerId: joined.peerId, kind: 'screen' })
})

test('zakończenie transmisji jest zgłaszane pozostałym', async () => {
  const viewer = await connect()
  const box = track(viewer)
  await viewer.join(ROOM, null)
  const streamer = await connect()
  const streamerJoined = await streamer.join(ROOM, null)
  await streamer.startStream('screen')
  await settle()

  await streamer.stopStream('screen')
  await settle()

  expect(box.streamStopped).toEqual([{ peerId: streamerJoined.peerId, kind: 'screen' }])
})

test('po zakończeniu ktoś inny może przejąć nadawanie', async () => {
  const first = await connect()
  await first.join(ROOM, null)
  const second = await connect()
  await second.join(ROOM, null)

  await first.startStream('screen')
  await first.stopStream('screen')
  await settle()

  await expect(second.startStream('screen')).resolves.toBeUndefined()
})

test('sygnał dociera do adresata z poprawnym nadawcą', async () => {
  const a = await connect()
  const aJoined = await a.join(ROOM, null)
  const b = await connect()
  const box = track(b)
  const bJoined = await b.join(ROOM, null)

  a.signal(bJoined.peerId, { sdp: 'offer' })
  await settle()

  expect(box.signals).toEqual([{ from: aJoined.peerId, payload: { sdp: 'offer' } }])
})

test('rozłączenie peera jest zgłaszane', async () => {
  const staying = await connect()
  const box = track(staying)
  await staying.join(ROOM, null)
  const leaving = await connect()
  const leavingJoined = await leaving.join(ROOM, null)
  await settle()

  leaving.close()
  await settle()

  expect(box.peersLeft).toEqual([leavingJoined.peerId])
})

test('zamknięcie okna nadającego zwalnia kanał dla pozostałych', async () => {
  const viewer = await connect()
  const box = track(viewer)
  await viewer.join(ROOM, null)
  const streamer = await connect()
  await streamer.join(ROOM, null)
  await streamer.startStream('screen')
  await settle()

  streamer.close()
  await settle()

  expect(box.streamStopped).toHaveLength(1)
  await expect(viewer.startStream('screen')).resolves.toBeUndefined()
})

test('rodzaj strumienia dociera do drugiego klienta', async () => {
  const a = await connect()
  await a.join(ROOM, null)
  const b = await connect()
  const box = track(b)
  await b.join(ROOM, null)

  await a.startStream('camera')

  await settle()
  expect(box.streamStarted[0]).toMatchObject({ kind: 'camera' })
})

test('dwa równoczesne startStream różnych rodzajów — obie obietnice się rozwiązują', async () => {
  // Regresja: pojedyncze pole `pendingStart` (bez podziału po `kind`) było
  // nadpisywane drugim wywołaniem, zanim serwer zdążył odpowiedzieć na
  // pierwsze. Potwierdzenie dla ekranu rozwiązywało wtedy obietnicę kamery,
  // a obietnica ekranu wisiała już bez szans na rozwiązanie.
  const client = await connect()
  await client.join(ROOM, null)

  const screen = client.startStream('screen')
  const camera = client.startStream('camera')

  await expect(Promise.all([screen, camera])).resolves.toEqual([undefined, undefined])
})

test('connect przerywa po limicie czasu zamiast wisieć', async () => {
  // Goły serwer TCP: przyjmuje połączenie i milczy. WebSocket nigdy nie dostanie
  // odpowiedzi na uzgodnienie protokołu, więc bez limitu czasu `connect` wisiałby
  // w nieskończoność — dokładnie to robi uśpiony Render, dopóki się nie obudzi.
  //
  // Śledzimy przyjęte gniazda i niszczymy je ręcznie w `finally`. Powód: gdy
  // `connect` po limicie czasu wywołuje `socket.close()` na WebSocket, który wciąż
  // łączy się (CONNECTING), Node (undici) potrafi po cichu otworzyć DRUGIE
  // połączenie TCP do tego samego adresu i nigdy go nie zamknąć — zaobserwowane
  // na Node 22.15 (Windows). Bez ręcznego `destroy()` `silent.close()` wisi
  // w nieskończoność czekając na to osierocone gniazdo, mimo że test WebSocket
  // już dawno się rozstrzygnął.
  const sockets = new Set<Socket>()
  const silent = createServer((socket) => {
    // celowo nic nie odpowiadamy — tylko śledzimy gniazdo, żeby dało się je
    // domknąć niezależnie od zachowania klienta
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve))
  const { port } = silent.address() as AddressInfo

  try {
    await expect(
      SignalingClient.connect(`ws://127.0.0.1:${port}`, 200)
    ).rejects.toThrow(/nie odpowiada/i)
  } finally {
    for (const socket of sockets) socket.destroy()
    await new Promise<void>((resolve) => silent.close(() => resolve()))
  }
})

// --- połączenie, które padło ------------------------------------------------

/** Serwer, który wpuszcza do pokoju i od tej chwili milczy — jak urwane łącze bez zamknięcia gniazda. */
async function serverSilentAfterJoin(): Promise<{ url: string; close: () => void }> {
  const silent = new WebSocketServer({ port: 0 })
  silent.on('connection', (socket) => {
    socket.once('message', () =>
      socket.send(JSON.stringify({ type: 'joined', peerId: 'ja', displayName: 'Ja', peers: [] }))
    )
  })
  await new Promise((resolve) => silent.once('listening', resolve))
  return {
    url: `ws://127.0.0.1:${(silent.address() as AddressInfo).port}`,
    close: () => {
      for (const socket of silent.clients) socket.terminate()
      silent.close()
    }
  }
}

const closeOf = (client: SignalingClient): Promise<void> =>
  new Promise((resolve) => client.on('close', resolve))

test('zgłoszenie na zerwanym połączeniu kończy się od razu, zamiast wisieć', async () => {
  // `send()` na zamkniętym gnieździe nie rzuca, tylko po cichu gubi wiadomość.
  const client = await connect()
  await client.join(ROOM, null)
  const closed = closeOf(client)
  client.close()
  await closed

  await expect(client.startStream('screen')).rejects.toThrow(/brak połączenia/i)
  // Serwer sam zwalnia transmisje rozłączonego, więc „przestań" jest już spełnione.
  await expect(client.stopStream('screen')).resolves.toBeUndefined()
})

test('zamykając połączenie, klient mówi serwerowi, że wychodzi', async () => {
  // Samo zamknięcie gniazda dochodzi przez pośrednika Rendera dopiero po 10–20 s.
  const recorder = new WebSocketServer({ port: 0 })
  await new Promise((resolve) => recorder.once('listening', resolve))
  const received = new Promise<string>((resolve) =>
    recorder.on('connection', (socket) => socket.on('message', (raw) => resolve(String(raw))))
  )
  try {
    const url = `ws://127.0.0.1:${(recorder.address() as AddressInfo).port}`
    ;(await SignalingClient.connect(url)).close()
    expect(await Promise.race([received, settle(1_000)])).toBe('{"type":"leave"}')
  } finally {
    recorder.close()
  }
})

test('zerwanie w trakcie zatrzymywania transmisji też je kończy', async () => {
  const silent = await serverSilentAfterJoin()
  try {
    const client = await SignalingClient.connect(silent.url)
    await client.join(ROOM, null)
    const stopping = client.stopStream('screen')
    silent.close()
    await expect(stopping).resolves.toBeUndefined()
  } finally {
    silent.close()
  }
})

test('serwer, który zamilkł, jest wykrywany jako zerwane połączenie', async () => {
  const silent = await serverSilentAfterJoin()
  try {
    const client = await SignalingClient.connect(silent.url, 1_000, 40)
    const closed = closeOf(client).then(() => 'zerwane')
    await client.join(ROOM, null)
    expect(await Promise.race([closed, settle(1_000)])).toBe('zerwane')
  } finally {
    silent.close()
  }
})

test('serwer, który nie odpowiada na wejście, nie wiesza okna na „łączę"', async () => {
  const mute = new WebSocketServer({ port: 0 })
  await new Promise((resolve) => mute.once('listening', resolve))
  try {
    const url = `ws://127.0.0.1:${(mute.address() as AddressInfo).port}`
    const client = await SignalingClient.connect(url, 1_000, 40)
    await expect(client.join(ROOM, null)).rejects.toThrow(/zerwane/i)
  } finally {
    for (const socket of mute.clients) socket.terminate()
    mute.close()
  }
})

test('puls nie zrywa zdrowego połączenia i nikomu się nie pokazuje', async () => {
  const other = await connect()
  const otherBox = track(other)
  await other.join(ROOM, null)
  const client = await SignalingClient.connect(`ws://127.0.0.1:${server.port}`, 1_000, 40)
  clients.push(client)
  const box = track(client)
  let closed = false
  client.on('close', () => (closed = true))
  await client.join(ROOM, null)

  await settle(400)

  expect(closed).toBe(false)
  expect(box.signals).toEqual([])
  expect(box.errors).toEqual([])
  expect(otherBox.signals).toEqual([])
})

test('sygnał do kogoś, kto właśnie wyszedł, nie wywraca czekającego zgłoszenia', async () => {
  const client = await connect()
  await client.join(ROOM, null)

  client.signal('osoba-ktorej-juz-nie-ma', { kind: 'quality' })

  await expect(client.startStream('camera')).resolves.toBeUndefined()
})
