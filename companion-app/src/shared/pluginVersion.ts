/**
 * Czy wtyczka TS3 jest dość nowa, żeby liczyć pokój z kanału, w którym
 * użytkownik SIEDZI, a nie z tego, na którym kliknął menu.
 *
 * Po co to w ogóle istnieje: wtyczka jest biblioteką DLL, której instalator
 * aplikacji nie niesie, a autoaktualizator nie dowozi. Podmienia ją człowiek,
 * ręcznie. Dopóki tego nie zrobi, jego aplikacja liczy pokój po staremu — i to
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
  const czlony = raw.trim().split('.')
  if (czlony.length === 0 || czlony.length > 4) return null

  const liczby: number[] = []
  for (const czlon of czlony.slice(0, 3)) {
    // `Number('')` to 0, a `Number('1a')` to NaN — pierwsze trzeba odrzucić
    // osobno, bo puste „1..2" nie jest wersją, tylko literówką.
    if (!/^\d+$/.test(czlon)) return null
    liczby.push(Number(czlon))
  }
  while (liczby.length < 3) liczby.push(0)
  return [liczby[0] as number, liczby[1] as number, liczby[2] as number]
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
    const roznica = (a[i] as number) - (b[i] as number)
    if (roznica !== 0) return roznica
  }
  return 0
}

/** Co wiemy o wtyczce na podstawie tego, co przekazała (albo nie przekazała). */
export function pluginVersionState(reported: string | null): PluginVersionState {
  if (reported === null || reported.trim().length === 0) return 'missing'

  const przekazana = parseVersion(reported)
  if (przekazana === null) return 'unreadable'

  const oczekiwana = parseVersion(EXPECTED_PLUGIN_VERSION)
  // Stała w tym pliku jest poprawna, więc to nie może się zdarzyć — ale bez
  // tego sprawdzenia typ zostaje `| null` i dalsza linia nie kompiluje się.
  if (oczekiwana === null) return 'unreadable'

  return compareVersions(przekazana, oczekiwana) >= 0 ? 'current' : 'outdated'
}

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
        `Podmień plik wtyczki.`
      )
    case 'missing':
      return (
        `Wtyczka TS3 nie podaje swojej wersji, czyli jest sprzed ` +
        `${EXPECTED_PLUGIN_VERSION}. Liczy pokój z kanału, NA KTÓRYM ` +
        `kliknięto menu, więc możesz trafić do innego lobby niż reszta. ` +
        `Podmień plik wtyczki.`
      )
    case 'unreadable':
      return (
        `Nie umiem odczytać wersji wtyczki TS3 („${reported?.trim()}"). ` +
        `Nie wiem, czy liczy pokój tak samo jak reszta — jeśli się nie ` +
        `widzicie, podmień plik wtyczki.`
      )
  }
}
