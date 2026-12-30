# Kodowanie ekranu na karcie — plan wdrożenia

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ekran idzie do widzów jako H.264 kodowane przez kartę graficzną, a gdy karta nie daje rady, tak jak dziś (VP8 z procesora).

**Architecture:** Przed ofertą ekranu `LobbySession.callPeer` pyta `cardEncodesH264()`, czy karta naprawdę oddaje zakodowany obraz. Jeśli tak, ustawia H.264 High na początku listy kodeków. Czyste funkcje (kolejność, start w SDP, tekst do tabeli) siedzą w `src/shared/codec.ts`.

**Tech Stack:** Electron 45 (Chromium 156), React 18, TypeScript, vitest w gołym Node, WebRTC i WebCodecs.

**Spec:** `docs/superpowers/specs/2026-12-30-kodowanie-na-karcie-design.md`

## Global Constraints

- Identyfikatory po angielsku, komentarze i teksty po polsku z pełnymi znakami, komunikaty commitów w czystym ASCII i bez linii o autorstwie.
- Kroki `Run:` z katalogu `companion-app/`, ścieżki w `git add` od korzenia repozytorium.
- Nie zmieniać końców linii w istniejących plikach.
- Kamera, serwer i ustawienia bez zmian. Bez nowych zależności.
- Kto nie ma sprawnego kodera w karcie, nie może mieć gorzej niż w 0.3.6.
- **Nie uruchamiać** niczego z `companion-app/e2e/` i nie przechwytywać pulpitu. Aplikację wolno odpalić tylko z ukrytym oknem i podstawionym obrazem.
- Bez `git push`, scalania i wydania: to osobna zgoda właściciela.
- Stan wyjściowy: 491 testów w aplikacji. Po każdym zadaniu `npx tsc --noEmit` bez błędów.

## Review Focus

1. **Widz rezygnuje albo wychodzi, gdy karta się sprawdza** — nie dostaje oferty i nie pojawia się fałszywy komunikat (zadanie 3).
2. **Karta przyjmuje klatki i milczy** — po 3 s idzie VP8, jest komunikat, okno żyje (zadania 2 i 3, na żywo w 6).
3. **Udostępnianie włączone jeszcze raz po awarii** — karta sprawdzana od nowa, bez zapamiętanego wyniku (zadanie 2).
4. **Widz, z którym nie wyszło H.264** — jego odpowiedź SDP zostaje nietknięta (zadanie 1).
5. **Połączenie jeszcze się uzgadnia** — kolumna „koder” pokazuje kreskę, nie `undefined` (zadanie 5).

---

### Task 1: Kolejność kodeków i start od 2 Mb/s

**Files:**
- Create: `companion-app/src/shared/codec.ts`
- Test: `companion-app/test/codec.test.ts`

**Interfaces:**
- Produces: `cardCodecFirst<T extends { sdpFmtpLine?: string }>(codecs: readonly T[]): T[]`; `withStartBitrate(sdp: string): string`

- [ ] **Step 1: Testy**

```ts
const VP8 = { mimeType: 'video/VP8' }
const RTX = { mimeType: 'video/rtx' }
const BASELINE = { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=42001f' }
const HIGH = { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=64001f' }

test('H.264 High idzie na początek, reszta zostaje w swojej kolejności', () => {
  expect(cardCodecFirst([VP8, RTX, BASELINE, HIGH])).toEqual([HIGH, VP8, RTX, BASELINE])
})
test('bez H.264 High kolejność się nie zmienia', () => {
  expect(cardCodecFirst([VP8, RTX, BASELINE])).toEqual([VP8, RTX, BASELINE])
})
test('start 2 Mb/s dostaje tylko H.264, a końce linii zostają', () => {
  const sdp = 'a=rtpmap:96 VP8/90000\r\na=fmtp:118 packetization-mode=1;profile-level-id=64001f\r\na=fmtp:111 minptime=10\r\n'
  expect(withStartBitrate(sdp)).toBe(sdp.replace('64001f', '64001f;x-google-start-bitrate=2000'))
})
test('odpowiedź bez H.264 zostaje nietknięta', () => {
  const sdp = 'a=rtpmap:96 VP8/90000\r\na=fmtp:98 profile-id=0\r\n'
  expect(withStartBitrate(sdp)).toBe(sdp)
})
```

- [ ] **Step 2:** Run: `npx vitest run test/codec.test.ts` → Expected: FAIL, brak modułu `codec`
- [ ] **Step 3:** Zaimplementuj obie funkcje. High to `profile-level-id=6400…`; start dopisuje się do linii `a=fmtp:` z `profile-level-id=`.
- [ ] **Step 4:** Run: `npx vitest run test/codec.test.ts` → Expected: 4 passed
- [ ] **Step 5:** `git add companion-app/src/shared/codec.ts companion-app/test/codec.test.ts && git commit -m "feat(kodeki): kolejnosc H.264 i start od 2 Mb/s"`

### Task 2: Sprawdzenie karty

**Files:**
- Create: `companion-app/src/renderer/webrtc/cardEncoder.ts`
- Test: `companion-app/test/card-encoder.test.ts`

**Interfaces:**
- Produces: `cardEncodesH264(): Promise<boolean>` — `true`: karta oddała paczkę; `false`: karta nie ma kodera H.264; odrzucenie: karta zawiodła (cisza przez 3 s albo błąd), powód w `message`.

- [ ] **Step 1: Testy** na podstawionych `globalThis.VideoEncoder` i `globalThis.VideoFrame` (atrapa z trybem `packet` / `silent` / `error`, przełącznikiem `supported`, licznikiem instancji i pomiarem `close()`):

```ts
test('karta, która oddała paczkę, koduje', …)            // resolves true, koder zamknięty, wszystkie klatki zamknięte
test('brak kodera w karcie to `false`', …)               // supported: false → false, zero instancji
test('milcząca karta to błąd po 3 s', …)                 // fałszywy zegar: 2999 ms nic, 3000 ms odrzucenie, koder zamknięty
test('błąd kodera niesie swój powód', …)                 // rejects 'popsuty'
test('równoczesne pytania dzielą jedno sprawdzenie, późniejsze robi nowe', …) // 2 naraz → 1 instancja, potem → 2
```

- [ ] **Step 2:** Run: `npx vitest run test/card-encoder.test.ts` → Expected: FAIL, brak modułu
- [ ] **Step 3:** Zaimplementuj `cardEncodesH264`: `avc1.640034`, 1920×1080, 30 kl/s, 8 Mb/s, `hardwareAcceleration: 'prefer-hardware'`, `latencyMode: 'realtime'`; najpierw `VideoEncoder.isConfigSupported`, potem 10 klatek NV12. Klatki z pamięci, nie z płótna: płótno czeka na tę samą kartę i zawiesiłoby sprawdzenie. Limit 3 s obejmuje całość, koder zawsze zamykany.
- [ ] **Step 4:** Run: `npx vitest run test/card-encoder.test.ts` → Expected: 5 passed
- [ ] **Step 5:** `git add companion-app/src/renderer/webrtc/cardEncoder.ts companion-app/test/card-encoder.test.ts && git commit -m "feat(kodeki): sprawdzenie, czy karta naprawde koduje"`

### Task 3: Sesja nadaje ekran przez kartę

**Files:**
- Modify: `companion-app/src/renderer/webrtc/session.ts` (`callPeer`, gałąź `answer` w `onSignal`, komentarz nad `applyEncoding`)
- Test: `companion-app/test/session-subscription.test.ts` (tu mieszka `FakeConnection`)

**Interfaces:**
- Consumes: `cardCodecFirst`, `withStartBitrate` (zadanie 1), `cardEncodesH264` (zadanie 2)

- [ ] **Step 1: Atrapy.** `vi.mock` dla `cardEncoder` z domyślnym `false`; `FakeConnection` dostaje `getTransceivers()` z zapisem `setCodecPreferences` (na zamkniętym połączeniu rzuca, jak przeglądarka) i zapis SDP z `setRemoteDescription`; `globalThis.RTCRtpSender.getCapabilities` oddaje `[VP8, HIGH]`.
- [ ] **Step 2: Testy**

```ts
test('ekran idzie przez kartę: H.264 High na początku', …)            // preferencje [HIGH, VP8], oferta wysłana
test('karta bez kodera zostawia kolejność przeglądarki', …)          // brak setCodecPreferences, oferta wysłana
test('kamera nie pyta karty', …)                                     // cardEncodesH264 niewołane
test('zawodna karta: komunikat i oferta jak dotąd', …)               // odrzucenie → onError z powodem, oferta wysłana
test('odrzucona kolejność kodeków: komunikat i oferta jak dotąd', …) // setCodecPreferences rzuca → onError, oferta wysłana
test('rezygnacja w trakcie sprawdzania karty nie daje oferty', …)    // połączenie zamknięte, zero ofert, zero onError
test('odpowiedź widza dostaje start 2 Mb/s', …)                      // setRemoteDescription z x-google-start-bitrate=2000
```

- [ ] **Step 3:** Run: `npx vitest run test/session-subscription.test.ts` → Expected: nowe testy FAIL, dotychczasowe PASS
- [ ] **Step 4:** Zmień `callPeer`: połączenie powstaje i trafia na listę jak dotąd, dopiero potem `await cardEncodesH264()` (tylko `screen`), kolejność kodeków na transceiverze wideo i oferta. Po czekaniu: jeśli połączenia nie ma już na liście, wyjście bez komunikatu. Błąd karty albo kolejności idzie do `callbacks.onError`: „Obraz koduje procesor, bo karta graficzna zawiodła: <powód>”. Gałąź `answer` przepuszcza SDP przez `withStartBitrate`.
- [ ] **Step 5:** Popraw komentarz nad `applyEncoding` („Aplikacja jeszcze z tego nie korzysta” przestaje być prawdą).
- [ ] **Step 6:** Run: `npm test` → Expected: wszystkie PASS
- [ ] **Step 7:** `git add companion-app/src/renderer/webrtc/session.ts companion-app/test/session-subscription.test.ts && git commit -m "feat(kodeki): ekran koduje karta graficzna"`

### Task 4: Ustawienia Chromium i przechwytywania

**Files:**
- Modify: `companion-app/src/main/index.ts` (przed `app.whenReady()` i w obsłudze przechwytywania)
- Modify: `companion-app/src/renderer/hooks/useCapture.ts` (`NATIVE_MAX`), `companion-app/src/shared/types.ts` (dwa komentarze o `source`), `companion-app/src/renderer/components/SettingsPanel.tsx` (etykieta)

- [ ] **Step 1:** `app.commandLine.appendSwitch('disable-features', 'MediaFoundationUseSWBRCForH264Desktop')` z komentarzem: z tym limitem ta sama karta dawała od 5 do 60 kl/s; mierzyć po każdym podniesieniu Electrona.
- [ ] **Step 2:** `desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 0, height: 0 } })` w obsłudze `setDisplayMediaRequestHandler`. Miniatury w oknie wyboru bez zmian.
- [ ] **Step 3:** `NATIVE_MAX = { width: 3840, height: 3840 }`: szerszego obrazu koder karty nie przyjmie, a kwadrat zostawia w spokoju pionowe 4K. Etykieta: „Źródło (natywna, do 4K)”.
- [ ] **Step 4:** Run: `npm run build`, potem `grep -c MediaFoundationUseSWBRCForH264Desktop out/main/index.js` → Expected: build OK, 1
- [ ] **Step 5:** `git add companion-app/src && git commit -m "feat(kodeki): ustawienia Chromium pod koder karty"`

### Task 5: Kolumna „koder”

**Files:**
- Modify: `companion-app/src/shared/diagnostics.ts` (`StreamStats`, `emptyStreamStats`), `companion-app/src/shared/codec.ts`
- Modify: `companion-app/src/renderer/hooks/useDiagnosticsReporter.ts`, `companion-app/src/renderer/components/Diagnostics.tsx`
- Test: `companion-app/test/codec.test.ts`, `companion-app/test/diagnostics.test.ts` (atrapy dostają dwa pola)

**Interfaces:**
- Produces: pola `codec: string | null` (np. `H264`) i `engine: string | null` (surowe `encoderImplementation` albo `decoderImplementation`) w `StreamStats`; `formatCodec(codec: string | null, engine: string | null): string`

- [ ] **Step 1: Test**

```ts
test('kolumna „koder” mówi, czy pracuje karta, czy procesor', () => {
  expect(formatCodec('H264', 'MediaFoundationVideoEncodeAccelerator (NVIDIA H.264 Encoder MFT)')).toBe('H264 · karta')
  expect(formatCodec('H264', 'ExternalDecoder (D3D11VideoDecoder)')).toBe('H264 · karta')
  expect(formatCodec('VP8', 'libvpx')).toBe('VP8 · procesor')
  expect(formatCodec('H264', 'FFmpeg (fallback from: ExternalDecoder (D3D11VideoDecoder))')).toBe('H264 · procesor')
  // Przeglądarka ukrywa nazwę przed kimś, kto sam nic nie przechwytuje.
  expect(formatCodec('H264', null)).toBe('H264')
  expect(formatCodec(null, null)).toBe('—')
})
```

- [ ] **Step 2:** Run: `npx vitest run test/codec.test.ts` → Expected: FAIL, brak `formatCodec`
- [ ] **Step 3:** Zaimplementuj `formatCodec` (karta = nazwa zaczyna się od `MediaFoundation` albo `ExternalDecoder`), dodaj pola do `StreamStats` i odczyt w `useDiagnosticsReporter` (kodek z wpisu `codec` pod `codecId`, bez `video/`), a w tabeli kolumnę „koder” za „kierunek”. Dotyczy obu kierunków; przy przestarzałych danych kreska jak w „ograniczenie”.
- [ ] **Step 4:** Run: `npm test` oraz `npx tsc --noEmit` → Expected: PASS, 0 błędów
- [ ] **Step 5:** `git add companion-app/src companion-app/test && git commit -m "feat(diagnostyka): kolumna koder w tabeli strumieni"`

### Task 6: Sprawdzenie na żywo, także w paczce, i notatki

**Files:**
- Modify: `TODO.md` § 1, `companion-app/README.md` („Płynność: co zmierzono”)

- [ ] **Step 1:** Ukryta **zbudowana** aplikacja, dwie osoby w lobby na lokalnym serwerze, podstawiony obraz. Odczyt `getStats()` z połączeń samej aplikacji: 1080p i 4K → `H264`, `MediaFoundation…`, ok. 60 kl/s, widz dekoduje tyle samo.
- [ ] **Step 2:** To samo na **spakowanej** aplikacji (`npm run package`): ma wyjść H.264, bo właśnie tu poprzednia próba zostawała przy VP8.
- [ ] **Step 3:** Zatrzymany wątek kodera: po ok. 3 s obraz idzie jako VP8, komunikat jest w oknie, okno odpowiada. Ponowne włączenie udostępniania po wznowieniu wątku → H.264.
- [ ] **Step 4:** Rezygnacja i powrót widza oraz zmiana rozdzielczości w trakcie: dalej H.264, bez zamrożenia.
- [ ] **Step 5:** `TODO.md` § 1: temat zamknięty dla ekranu, co zostało (AV1, prawdziwa gra, AMD i Intel, pomiar po podniesieniu Electrona). README: nowy wiersz pomiaru i kto koduje.
- [ ] **Step 6:** Run: `npx tsc --noEmit`, `npm test`, `npm run build` → Expected: wszystko zielone
- [ ] **Step 7:** `git add TODO.md companion-app/README.md && git commit -m "docs(kodeki): wyniki po przejsciu na koder karty"`
