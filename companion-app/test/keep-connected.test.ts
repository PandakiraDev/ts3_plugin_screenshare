import { afterEach, expect, test, vi } from 'vitest'
import {
  startSignalingServer,
  type SignalingServer
} from '../../signaling-server/src/server.js'
import { MemoryKeyStore } from '../../signaling-server/src/keys.js'
import { keepConnected, reconnectDelayMs } from '../src/renderer/signaling/keepConnected'

const ROOM = 'd'.repeat(64)

let server: SignalingServer | null = null
let stop: (() => void) | null = null

afterEach(async () => {
  stop?.()
  stop = null
  await server?.close()
  server = null
})

/** Port, na którym chwilowo nikt nie słucha — jak serwer, który jeszcze nie wstał. */
async function freePort(): Promise<number> {
  const probe = await startSignalingServer({ port: 0 })
  await probe.close()
  return probe.port
}

function connectTo(port: number, apiKey = ''): Record<string, ReturnType<typeof vi.fn>> {
  const handlers = {
    onJoined: vi.fn(),
    onLost: vi.fn(),
    onAttemptFailed: vi.fn(),
    onBadKey: vi.fn()
  }
  stop = keepConnected(
    `ws://127.0.0.1:${port}`,
    (signaling) => signaling.join(ROOM, 'Ala', apiKey),
    handlers,
    () => 20
  )
  return handlers
}

const calls = (mock: ReturnType<typeof vi.fn> | undefined, count: number): Promise<void> =>
  vi.waitFor(() => expect(mock?.mock.calls.length).toBeGreaterThanOrEqual(count), 4_000)

test('serwer, który wstaje dopiero po chwili, i tak zostaje złapany', async () => {
  // Zgłoszenie z grudnia 2026: aplikacja próbowała raz, dostawała odmowę
  // i zostawała na „Nie udało się połączyć" do ponownego otwarcia okna.
  const port = await freePort()
  const handlers = connectTo(port)
  await calls(handlers['onAttemptFailed'], 2)
  expect(handlers['onAttemptFailed']?.mock.calls[0]?.[0]).toMatch(/nie udało się połączyć/i)

  server = await startSignalingServer({ port })

  await calls(handlers['onJoined'], 1)
  expect(handlers['onLost']).not.toHaveBeenCalled()
})

test('po restarcie serwera wchodzi do pokoju jeszcze raz', async () => {
  server = await startSignalingServer({ port: 0 })
  const { port } = server
  const handlers = connectTo(port)
  await calls(handlers['onJoined'], 1)

  await server.close()
  await calls(handlers['onLost'], 1)
  server = await startSignalingServer({ port })

  await calls(handlers['onJoined'], 2)
  expect(handlers['onLost']).toHaveBeenCalledTimes(1)
})

test('odrzucony klucz kończy próby, bo bez człowieka nic się nie zmieni', async () => {
  server = await startSignalingServer({ port: 0, keyStore: new MemoryKeyStore(['dobry']) })
  const handlers = connectTo(server.port, 'zly')

  await calls(handlers['onBadKey'], 1)
  await new Promise((resolve) => setTimeout(resolve, 150))

  expect(handlers['onBadKey']).toHaveBeenCalledTimes(1)
  expect(handlers['onAttemptFailed']).not.toHaveBeenCalled()
})

test('zatrzymanie kończy próby i nie udaje awarii', async () => {
  server = await startSignalingServer({ port: 0 })
  const handlers = connectTo(server.port)
  await calls(handlers['onJoined'], 1)

  stop?.()
  await new Promise((resolve) => setTimeout(resolve, 150))

  expect(handlers['onJoined']).toHaveBeenCalledTimes(1)
  expect(handlers['onLost']).not.toHaveBeenCalled()
})

test('odstęp rośnie, ale ktoś patrzący na okno nie czeka dłużej niż 15 s', () => {
  expect([0, 1, 2, 3, 4, 50].map(reconnectDelayMs)).toEqual([
    1_000, 2_000, 4_000, 8_000, 15_000, 15_000
  ])
})
