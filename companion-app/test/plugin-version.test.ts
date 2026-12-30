import { expect, test } from 'vitest'
import {
  EXPECTED_PLUGIN_VERSION,
  pluginVersionNote,
  pluginVersionState
} from '../src/shared/pluginVersion'

test('oczekiwana wersja jest tą samą wersją', () => {
  expect(pluginVersionState(EXPECTED_PLUGIN_VERSION)).toBe('current')
})

test('starsza wtyczka jest rozpoznana jako stara', () => {
  expect(pluginVersionState('0.1.0')).toBe('outdated')
})

test('nowsza wtyczka jest w porządku, nie podejrzana', () => {
  // Aplikacja nie ma prawa krzyczeć na wtyczkę NOWSZĄ od siebie: to znaczy
  // tylko, że ktoś wyprzedził wydanie aplikacji, a nie że coś jest zepsute.
  expect(pluginVersionState('0.3.0')).toBe('current')
  expect(pluginVersionState('1.0.0')).toBe('current')
})

test('brak wersji znaczy wtyczka sprzed tej zmiany', () => {
  // Nie „brak danych": żadna wtyczka od 0.2.0 nie milczy, więc milczenie JEST
  // odpowiedzią.
  expect(pluginVersionState(null)).toBe('missing')
  expect(pluginVersionState('')).toBe('missing')
  expect(pluginVersionState('   ')).toBe('missing')
})

test('0.10.0 jest NOWSZE od 0.2.0, a nie starsze', () => {
  /*
   * Pułapka, dla której to porównanie w ogóle jest funkcją, a nie jedną linią:
   * jako napisy „0.10.0" < „0.2.0", bo „1" < „2". Porównanie leksykograficzne
   * ogłosiłoby więc nowszą wtyczkę starą i kazałoby człowiekowi podmieniać
   * plik, który jest już nowszy od oczekiwanego.
   */
  expect(pluginVersionState('0.10.0')).toBe('current')
  expect(pluginVersionState('0.2.10')).toBe('current')
})

test('wersja skrócona jest tą samą wersją, nie błędem', () => {
  expect(pluginVersionState('0.2')).toBe('current')
  expect(pluginVersionState('1')).toBe('current')
  expect(pluginVersionState('0.1')).toBe('outdated')
})

test('śmieci są odróżniane od braku wersji', () => {
  // Inny stan, bo inne zdanie dla człowieka: „nie podaje" i „podaje bzdurę" to
  // dwie różne diagnozy, a druga nie pozwala nic stwierdzić o liczeniu pokoju.
  expect(pluginVersionState('abc')).toBe('unreadable')
  expect(pluginVersionState('0.2.x')).toBe('unreadable')
  expect(pluginVersionState('1..2')).toBe('unreadable')
  expect(pluginVersionState('0.2.0.1.7')).toBe('unreadable')
})

test('nota milczy tylko wtedy, gdy nie ma o czym mówić', () => {
  expect(pluginVersionNote(EXPECTED_PLUGIN_VERSION)).toBeNull()
  expect(pluginVersionNote('9.9.9')).toBeNull()
})

test('nota mówi, CO Z TEGO WYNIKA, nie samą liczbę', () => {
  // „Stara wtyczka" nic nie znaczy dla kogoś, kto nie czytał kodu. Skutek —
  // inne lobby niż reszta — znaczy.
  for (const reported of [null, '0.1.0']) {
    const note = pluginVersionNote(reported)
    expect(note).not.toBeNull()
    expect(note).toMatch(/innego lobby/)
  }
})

test('nota radzi restart TeamSpeaka, a nie ręczną podmianę pliku', () => {
  // Instalator podmienia wtyczkę sam (`build/installer.nsh`), ale wczytana do
  // TeamSpeaka zostaje w pamięci do jego restartu.
  for (const reported of [null, '0.1.0', '0.2.x']) {
    expect(pluginVersionNote(reported)).toMatch(/uruchom TeamSpeaka ponownie/i)
    expect(pluginVersionNote(reported)).not.toMatch(/podmień/i)
  }
})

test('nota o śmieciach nie twierdzi, że pokój liczy się po staremu', () => {
  // Przy nieczytelnej wersji NIE WIEMY, jak liczy — i nie wolno zgadywać
  // w którąkolwiek stronę.
  const note = pluginVersionNote('0.2.x')
  expect(note).toMatch(/Nie wiem/)
  expect(note).not.toMatch(/NA KTÓRYM/)
})

test('nota podaje wersję, którą zobaczył, żeby dało się ją porównać', () => {
  // Cały sens: dwie osoby porównują to przez telefon.
  expect(pluginVersionNote('0.1.0')).toContain('0.1.0')
  expect(pluginVersionNote('0.1.0')).toContain(EXPECTED_PLUGIN_VERSION)
})
