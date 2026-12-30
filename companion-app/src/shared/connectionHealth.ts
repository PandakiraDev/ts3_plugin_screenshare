/**
 * Co jest nie tak z połączeniem — wyliczane z bieżących warunków, nigdy
 * z zapamiętanych zdarzeń.
 *
 * Dlaczego stan, a nie zdarzenia: z jednorazowego „połączenie nie wstało" nie
 * da się dowiedzieć, że problem MINĄŁ. Pasek zbudowany na zdarzeniach wisiałby
 * po ustaniu przyczyny i wymagałby przycisku zamykania. Ten model gaśnie sam.
 */
export type ConnectionProblem =
  /**
   * Straciliśmy połączenie z serwerem już po wejściu do pokoju. Stan
   * TERAŹNIEJSZY, nie zapamiętane zdarzenie: `useLobby` zeruje go po powrocie
   * do pokoju, więc pasek gaśnie sam.
   */
  | { kind: 'signaling-closed' }
  | { kind: 'server-waking'; secondsWaiting: number }
  | { kind: 'server-unreachable' }
  | { kind: 'peer-unreachable'; names: string[] }
  | { kind: 'slow-uplink' }
  | { kind: 'viewers-struggling' }

/** Zwykłe połączenie wstaje od razu; dłuższe czekanie to budzący się Render. */
export const SERVER_WAKING_AFTER_MS = 5_000

/**
 * Od kiedy to już nie jest budzenie. Render podaje na nie około minuty,
 * zmierzone 2026-12-30 po 17 minutach ciszy: 18 s.
 */
export const SERVER_UNREACHABLE_AFTER_MS = 120_000

/**
 * Ile pierwszych sekund strumienia ignorujemy przy ocenie łącza.
 *
 * Pomiar z TODO § 1: przy kamerze 1080p60 `qualityLimitationReason` było
 * `bandwidth` do ~41 s, po czym samo spadło do `none` — sterowanie przepływem
 * dochodziło do równowagi, łącze nie miało z tym nic wspólnego. 45 s daje zapas
 * ponad tę wartość.
 */
export const UPLINK_WARMUP_MS = 45_000

/** Jak długo ograniczenie musi się utrzymać PO rozbiegu, zanim coś powiemy. */
export const UPLINK_DEBOUNCE_MS = 10_000

/**
 * Jeden problem naraz, po priorytecie. Kolejność odzwierciedla zagnieżdżenie:
 * bez serwera informacja o łączu jest bez znaczenia.
 */
export function pickProblem(input: {
  connectingForMs: number | null
  unreachableNames: string[]
  uplinkSlow: boolean
  viewersStruggling: boolean
  signalingClosed: boolean
}): ConnectionProblem | null {
  /*
   * Zerwane gniazdo sygnalizacji PRZED wszystkim innym: to przyczyna, a okno
   * odzyskuje je samo. Każda inna rada posłałaby użytkownika do przykręcania
   * rozdzielczości albo do cudzego firewalla, podczas gdy okno jest głuche.
   *
   * Dlaczego przegrywają pozostałe, choć część z nich jest dalej świeża:
   * - `viewersStruggling` faktycznie przestaje być odświeżane: raporty widzów
   *   jadą wiadomością `signal` przez to gniazdo. Gaśnie samo po
   *   `QUALITY_STALE_AFTER_MS` (15 s, `shared/viewerQuality.ts`), więc przez te
   *   15 s podawałoby ostatni werdykt jako bieżący.
   * - `unreachableNames` aktualizuje się DALEJ — bierze się z lokalnego
   *   `connectionstatechange` na naszych połączeniach (`session.ts`,
   *   `markReachability`), a nie z serwera. Przegrywa z dwóch innych powodów:
   *   nazwy dokłada mu skład lobby, a ten po zerwaniu jest zamrożony, i zdanie
   *   o NAT-cie albo firewallu konkretnej osoby wskazywałoby winnego w chwili,
   *   w której padło nam łącze do serwera — kierunkowe kłamstwo tej samej
   *   klasy co opisane przy `peer-unreachable` niżej.
   * - `uplinkSlow` też jest świeży (`getStats` na własnych nadajnikach, bez
   *   udziału serwera). Przegrywa, bo pasek mówi jedną rzecz naraz, a rada
   *   „zmniejsz rozdzielczość" nie dotyka tego, co użytkownik właśnie stracił.
   * - `connectingForMs` jest ustawione razem z tym polem tylko wtedy, gdy klucz
   *   odrzucono dopiero przy powrocie i człowiek wpisał nowy.
   */
  if (input.signalingClosed) return { kind: 'signaling-closed' }
  if (input.connectingForMs !== null && input.connectingForMs >= SERVER_UNREACHABLE_AFTER_MS) {
    return { kind: 'server-unreachable' }
  }
  if (input.connectingForMs !== null && input.connectingForMs >= SERVER_WAKING_AFTER_MS) {
    return {
      kind: 'server-waking',
      secondsWaiting: Math.floor(input.connectingForMs / 1000)
    }
  }
  if (input.unreachableNames.length > 0) {
    return { kind: 'peer-unreachable', names: input.unreachableNames }
  }
  if (input.uplinkSlow) return { kind: 'slow-uplink' }
  // Niżej niż zatkane łącze: obie sytuacje mają tę samą radę, ale tamta
  // nazywa przyczynę dokładniej.
  if (input.viewersStruggling) return { kind: 'viewers-struggling' }
  return null
}

function formatWait(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`
}

export function problemText(problem: ConnectionProblem): string {
  switch (problem.kind) {
    case 'signaling-closed':
      // Celowo NIE obiecuje, że trwający obraz się nie przerwie: przy powrocie
      // połączenia zestawiają się od nowa, więc na chwilę mrugnie.
      return (
        'Połączenie z serwerem zerwane. Łączę ponownie… Do tego czasu nie zobaczysz ' +
        'nowych osób ani transmisji.'
      )
    case 'server-waking':
      return (
        'Serwer się budzi — pierwsze połączenie wieczorem trwa kilkadziesiąt ' +
        `sekund. Czekam… (${formatWait(problem.secondsWaiting)})`
      )
    case 'server-unreachable':
      // Awaria serwera i brak internetu wyglądają stąd identycznie, więc zdanie
      // podaje sposób na odróżnienie, zamiast wskazywać jednego winnego.
      return (
        'Nie mogę połączyć się z serwerem. Sprawdź internet, a jeśli działa, to awaria ' +
        'po stronie serwera. Próbuję dalej…'
      )
    case 'peer-unreachable':
      // Przy kilku osobach wymieniamy liczbę, nie listę: pasek ma jedną linijkę,
      // a lista nazwisk rozepchnęłaby go na pół okna.
      //
      // Zdanie musi być neutralne kierunkowo: rejestr `failedConnections` w
      // session.ts miesza połączenia WYCHODZĄCE (`out:`, my nadajemy) i
      // PRZYCHODZĄCE (`in:`, ktoś nadaje do nas) — z samej nazwy na liście nie
      // wiadomo, w którą stronę padło. „Obraz od tej osoby nie dojdzie" byłoby
      // fałszywe przy awarii połączenia wychodzącego (my nadajemy, adresat nie
      // widzi NASZEGO obrazu) — a układ „jeden nadaje, kilku ogląda" jest tu
      // najczęstszy, więc ten fałszywy wariant widziałoby się częściej niż
      // prawdziwy. Nie precyzuj z powrotem kierunku bez dodania pola
      // `direction` do rejestru — inaczej wracamy do kłamstwa.
      return problem.names.length === 1
        ? `Nie udało się zestawić połączenia z ${problem.names[0]} — obraz między ` +
            'wami nie przejdzie. Zwykle winny jest restrykcyjny NAT albo firewall.'
        : `Nie udało się zestawić połączenia z ${problem.names.length} osobami — ` +
            'obraz między wami nie przejdzie. Zwykle winny jest restrykcyjny NAT ' +
            'albo firewall.'
    case 'slow-uplink':
      return 'Twoje łącze nie nadąża — zmniejsz rozdzielczość albo FPS w ustawieniach.'
    case 'viewers-struggling':
      return 'Obraz zacina się u wszystkich widzów — zmniejsz rozdzielczość albo FPS.'
  }
}

/** Stan obserwacji łącza. Trzyma go hook, przesuwa `advanceUplinkWatch`. */
export interface UplinkWatch {
  /** Kiedy zaczęliśmy nadawać; null = nie nadajemy. */
  sharingSince: number | null
  /** Od kiedy trwa ograniczenie liczone PO rozbiegu; null = nie trwa. */
  limitedSince: number | null
  /**
   * Posortowany, złączony zestaw aktualnie nadawanych rodzajów strumienia
   * (np. `'camera,screen'`); pusty string = nie nadajemy. Identyfikuje bieżący
   * rozbieg — zmiana zestawu (np. dołożenie kamery do trwającego udostępniania
   * ekranu) zaczyna go od nowa, patrz niżej.
   */
  sharingKey: string
}

export const NO_UPLINK_WATCH: UplinkWatch = {
  sharingSince: null,
  limitedSince: null,
  sharingKey: ''
}

/**
 * Uwaga na kolejność: w czasie rozbiegu `limitedSince` w ogóle się NIE zaczyna
 * liczyć. Gdyby zaczynało, licznik debounce'u zdążyłby dobiec do końca razem
 * z rozbiegiem i komunikat wyskoczyłby dokładnie w momencie, w którym
 * ograniczenie samo znika.
 *
 * Zmiana `sharingKey` (inny zestaw nadawanych rodzajów niż w poprzedniej
 * próbce) zaczyna rozbieg od nowa — bez tego stary `sharingSince` przetrwałby
 * np. dołożenie kamery do trwającego udostępniania ekranu, a dawno ubiegły
 * rozbieg ekranu maskowałby świeży rozbieg kamery: pasek oskarżyłby łącze
 * w trakcie ramp-upu sterowania przepływem, dokładnie tego, co rozbieg ma
 * tłumić (patrz komentarz przy UPLINK_WARMUP_MS wyżej). Świadomy koszt:
 * włączenie ALBO wyłączenie kamery w trakcie sesji ucisza ostrzeżenie o łączu
 * na kolejne 45 s, nawet jeśli łącze faktycznie jest zatkane. Wybieramy
 * chwilową ciszę zamiast fałszywego oskarżenia — komunikat, który raz
 * skłamie, przestaje być czytany.
 */
export function advanceUplinkWatch(
  watch: UplinkWatch,
  sample: { sharingKey: string; limited: boolean; now: number }
): UplinkWatch {
  if (sample.sharingKey === '') return NO_UPLINK_WATCH

  // Nowy zestaw strumieni = nowy rozbieg, od zera. `sharingSince` ustawiony na
  // `sample.now` gwarantuje, że poniższe `inWarmup` wyjdzie prawdziwe (różnica
  // to 0 < UPLINK_WARMUP_MS), więc druga gałąź niżej i tak zawsze widzi
  // `startingNewRun === false` — `limitedSince` nie musi tego osobno sprawdzać.
  const startingNewRun = sample.sharingKey !== watch.sharingKey
  const sharingSince = startingNewRun ? sample.now : (watch.sharingSince ?? sample.now)
  const inWarmup = sample.now - sharingSince < UPLINK_WARMUP_MS
  if (inWarmup || !sample.limited) {
    return { sharingSince, limitedSince: null, sharingKey: sample.sharingKey }
  }

  return {
    sharingSince,
    limitedSince: watch.limitedSince ?? sample.now,
    sharingKey: sample.sharingKey
  }
}

export function isUplinkSlow(watch: UplinkWatch, now: number): boolean {
  if (watch.limitedSince === null) return false
  return now - watch.limitedSince >= UPLINK_DEBOUNCE_MS
}
