import { expect, test, vi } from 'vitest'
import { readSystemStats } from '../src/main/metrics'

// Dwa procesy z paczki 0.3.7-beta.1 w trakcie udostępniania. W każdym z nich
// ok. 200 MB `workingSetSize` to te same, wspólne strony programu.
vi.mock('electron', () => ({
  app: {
    getAppMetrics: () => [
      {
        cpu: { percentCPUUsage: 1.5 },
        memory: { workingSetSize: 479 * 1024, privateBytes: 242 * 1024 }
      },
      {
        cpu: { percentCPUUsage: 0.5 },
        memory: { workingSetSize: 412 * 1024, privateBytes: 231 * 1024 }
      }
    ]
  }
}))

test('RAM to suma własnej pamięci procesów, bez stron wspólnych liczonych po kilka razy', () => {
  expect(readSystemStats()).toEqual({ cpuPercent: 2, memoryMb: 473, gpu: null })
})
