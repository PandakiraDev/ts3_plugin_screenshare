/**
 * Czy wtyczka TS3 jest dość nowa, żeby liczyć pokój z kanału, w którym
 * użytkownik SIEDZI, a nie z tego, na którym kliknął menu.
 *
 * Po co to w ogóle istnieje: aplikacja aktualizuje się sama, a z nią plik
 * wtyczki (`build/installer.nsh`), ale działający TeamSpeak trzyma w pamięci
 * starą bibliotekę aż do restartu. Do tego czasu liczy pokój po staremu — i to
 * jest DOKŁADNIE ta przyczyna, dla której dwie osoby z jednego kanału
 * głosowego potrafiły wylądować w dwóch różnych lobby.
 *
 * Dlatego brak informacji o wersji NIE jest tu brakiem danych, a odpowiedzią:
 * wtyczka, która nie mówi, jaka jest, jest wtyczką sprzed tej zmiany. Żadna
 * nowsza nie milczy.
 *
 * Nowy plik, nie `diagnostics.ts`: tamten ma już 783 linie, a to jest osobne
 * pytanie o osobny kawałek instalacji.
 */

/**
 * Wersja wtyczki, od której pokój liczy się z kanału obecności.
 *
 * Trzymana w aplikacji, a nie odpytywana z sieci: aplikacja i wtyczka wychodzą
 * jednym wydaniem, więc build aplikacji WIE, czego oczekuje. Odpytywanie
 * dokładałoby sieć do rzeczy, która jest stałą.
 */
export const EXPECTED_PLUGIN_VERSION = '0.2.0'

export type PluginVersionState =
  /** Ta sama albo nowsza niż oczekiwana. */
  | 'current'
  /** Starsza — pokój liczy po staremu, z klikniętego kanału. */
  | 'outdated'
  /** Wtyczka nie przekazała wersji wcale, czyli jest sprzed tej zmiany. */
  | 'missing'
  /** Przekazała coś, czego nie umiemy odczytać. */
  | 'unreadable'

/**
 * Rozbija `major.minor.patch` na liczby. `null`, gdy to nie jest wersja.
 *
 * Brakujące człony dopełniamy zerami („0.2" to „0.2.0"), bo wersja skrócona
 * jest tą samą wersją, a nie błędem. Nadmiarowe człony ignorujemy.
 */
function parseVersion(raw: string): [number, number, number] | null {
  const parts = raw.trim().split('.')
  if (parts.length === 0 || parts.length > 4) return null

  const numbers: number[] = []
  for (const part of parts.slice(0, 3)) {
    // `Number('')` to 0, a `Number('1a')` to NaN — pierwsze trzeba odrzucić
    // osobno, bo puste „1..2" nie jest wersją, tylko literówką.
    if (!/^\d+$/.test(part)) return null
    numbers.push(Number(part))
  }
  while (numbers.length < 3) numbers.push(0)
  return [numbers[0] as number, numbers[1] as number, numbers[2] as number]
}

/**
 * Porównanie LICZBOWE, człon po członie. Dodatnie = `a` nowsze.
 *
 * Porównanie napisów byłoby tu pułapką: „0.10.0" jest leksykograficznie
 * MNIEJSZE od „0.2.0", więc nowsza wtyczka zostałaby ogłoszona starą. Jest na
 * to test.
 */
function compareVersions(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    const difference = (a[i] as number) - (b[i] as number)
    if (difference !== 0) return difference
  }
  return 0
}

/** Co wiemy o wtyczce na podstawie tego, co przekazała (albo nie przekazała). */
export function pluginVersionState(reported: string | null): PluginVersionState {
  if (reported === null || reported.trim().length === 0) return 'missing'

  const actual = parseVersion(reported)
  if (actual === null) return 'unreadable'

  const expected = parseVersion(EXPECTED_PLUGIN_VERSION)
  // Stała w tym pliku jest poprawna, więc to nie może się zdarzyć — ale bez
  // tego sprawdzenia typ zostaje `| null` i dalsza linia nie kompiluje się.
  if (expected === null) return 'unreadable'

  return compareVersions(actual, expected) >= 0 ? 'current' : 'outdated'
}

/** Restart wczytuje plik, który instalator już podmienił. Druga rada jest na wypadek, gdyby nie zdołał. */
const RESTART_ADVICE =
  'Uruchom TeamSpeaka ponownie, a jeśli to nie pomoże, zainstaluj aplikację jeszcze raz.'

/**
 * Zdanie dla człowieka, albo `null` gdy nie ma o czym mówić.
 *
 * Mówi, CO Z TEGO WYNIKA, a nie samą liczbę: „stara wtyczka" nic nie znaczy
 * dla kogoś, kto nie czytał tego kodu, a „trafisz do innego lobby" znaczy.
 */
export function pluginVersionNote(reported: string | null): string | null {
  switch (pluginVersionState(reported)) {
    case 'current':
      return null
    case 'outdated':
      return (
        `Wtyczka TS3 jest stara (${reported?.trim()}, potrzebna ` +
        `${EXPECTED_PLUGIN_VERSION}). Liczy pokój z kanału, NA KTÓRYM ` +
        `kliknięto menu, więc możesz trafić do innego lobby niż reszta. ` +
        RESTART_ADVICE
      )
    case 'missing':
      return (
        `Wtyczka TS3 nie podaje swojej wersji, czyli jest sprzed ` +
        `${EXPECTED_PLUGIN_VERSION}. Liczy pokój z kanału, NA KTÓRYM ` +
        `kliknięto menu, więc możesz trafić do innego lobby niż reszta. ` +
        RESTART_ADVICE
      )
    case 'unreadable':
      return (
        `Nie umiem odczytać wersji wtyczki TS3 („${reported?.trim()}"). ` +
        `Nie wiem, czy liczy pokój tak samo jak reszta. ` +
        RESTART_ADVICE
      )
  }
}
