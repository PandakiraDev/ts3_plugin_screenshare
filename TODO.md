# TODO

Rzeczy odłożone świadomie, z ustaleniami potrzebnymi do podjęcia tematu.

---

## 1. Kodowanie na karcie graficznej — ekran gotowy, co zostało

Ekran koduje karta (H.264), kamera zostaje przy VP8 na procesorze. Powody i decyzje:
[projekt](docs/superpowers/specs/2026-12-30-kodowanie-na-karcie-design.md).

**ZMIERZONE 2026-12-30** — spakowana aplikacja, prawdziwe okno z ruchomą sceną jako
źródło, 60 FPS w ustawieniach, jeden widz, RTX 4070, 1–3 próby na przemian ze starą
wersją. „Rdzenie” to procesor całej aplikacji nadającego:

| okno → wysyłane | 0.3.6: VP8 na procesorze | H.264 na karcie | i klatki zostają w karcie |
|---|---|---|---|
| 1080p → 1080p | start 15–37 kl/s, potem 40; 0,94 rdzenia | 56 kl/s od startu; 0,49 rdzenia | 57; 0,29 |
| 1440p → 1080p | start 17–31, potem 47; 1,15 | 51 od startu; 0,59 | 53; 0,34 |
| 4K → 1080p | start 17–30, potem 32; 1,16 | 31–40 od startu; 0,82 | 48–57; 0,41 |
| 4K → 4K | 5–9, potem 6; 1,15 | 30–33 od startu; 1,03 | 50; 0,52 |

Zwykłe przechwytywanie okna 4K mocno się waha: w późniejszych próbach dawało od 30 do
55 kl/s, a prawdziwa gra miała 37.

**Ostatnia kolumna działa od drugiego uruchomienia.** To funkcja Chromium
`WebRtcAllowWgcUsingTexture` (Windows 11 24H2 lub nowszy), którą włącza się tylko przed
startem okna. Awaria procesu graficznego kończy w niej udostępnianie, więc dostają ją
tylko karty, które już kodowały. Pamięta o tym plik `card-encodes.txt` w danych aplikacji:
powstaje, gdy ktoś ogląda udostępniany ekran i karta koduje, a znika, gdy karta zawiedzie.
Koszt: przy oknie 4K ok. 0,3–0,4 GB więcej pamięci karty, jej obciążenie bez zmian.

To samo porównanie dla okna 1080p z tekstem, po dwie próby. O ile widz jest z tyłu:

| co robi nadający | 0.3.6 | teraz |
|---|---|---|
| klika | 0,07–1,2 s, najgorzej 3,3 s | 0,05–0,13 s, najgorzej 0,14 s |
| przewija przez 6 s | 1,9 s | 0,06 s |
| zmienia całą stronę | 0,44 s | 0,19 s |
| ciągnie ramkę okna | 1,9 s | 0,07 s |
| kończy przewijanie | rozmazane jeszcze ok. 2 s | ostre od razu |

Koszt na wolnym łączu, zmierzony na emulatorze: przy 10 Mb/s ciągnięcie ramki
udostępnianego okna opóźnia głos w TeamSpeaku do 0,3 s, dopóki trwa. Przy 5 Mb/s start gry
potrafi go przez kilkanaście sekund opóźniać do 0,2 s (0.3.6: do 0,08 s), potem jest tak
samo jak w 0.3.6.

**Dlaczego pierwsza próba nie wyszła:** Electron 33 nie umiał wysyłać H.264
(`InvalidModificationError`), a `try/catch` połykał błąd, więc wyglądało, że działa.
AV1 i VP9 kodował wtedy procesor i żadna flaga tego nie zmieniała.

**Pułapki, na których łatwo stracić dzień:**

- **Przeglądarka mówi, że karta koduje, a karta milczy** (zgłaszane na AMD). Dlatego
  przed ofertą karta dostaje prawdziwe klatki, i to w osobnym procesie: koder, który
  zawisł przy uruchamianiu, zatrzymuje w swoim oknie całe przechwytywanie.
- **Chromium, zmniejszając obraz przy przechwytywaniu, gubi opis kolorów.** VP8 to nie
  szkodzi, a H.264 bez opisu widz czyta w innym standardzie (różnica do 18/255).
  Dlatego źródło bierzemy w pełnym rozmiarze, a zmniejsza je nadajnik.
- **Podpowiedź `detail` nie pasuje do karty.** Chromium ogranicza wtedy jakość tak, że
  gra idzie raz w 60, raz w 5 kl/s. Po wyłączeniu tego limitu
  (`MediaFoundationUseSWBRCForH264Desktop`) karta robi z nieruchomego tekstu klatki po
  0,7 MB i widz jest do 2 s z tyłu. Dlatego ekran z karty dostaje `motion`, a rozdzielczości
  pilnuje `maintain-resolution`.
- **Nieparzysty rozmiar okna wywraca okno aplikacji**, gdy klatki zostają w karcie
  (0xC0000005, np. 1920×1081), a inne takie rozmiary koduje procesor. Dlatego
  `evenFrames.ts` ucina nieparzysty piksel, zanim klatka dojdzie do WebRTC. Ta sama droga
  prostuje kolory VP8, które wzięte prosto z przechwytywania są przekłamane (do 20/255).
- **Ścieżka złożona w JS nie powtarza klatek.** Bez powtórek widz, który wszedł na
  nieruchome okno, ma czarny kafelek. Kopię klatki nadajnik wyrzuca, więc ostatnia jest
  co sekundę rysowana od nowa. Okres zegara to 900 ms: w ukrytym oknie Chromium budzi
  zegary raz na sekundę i przy równych 1000 ms wypadało czasem co drugie powtórzenie.
- **Zminimalizowana aplikacja ma wolniejsze zegary.** Windows 11 rozciąga jej wtedy 5 ms
  do 15 ms, a przechwytywanie liczy nimi klatki i spadało z 57 do 32 kl/s. Wyłącza to
  `keepTimersPrecise` z modułu natywnego, wystarczy w procesie głównym. Według Microsoftu
  dotyczy to też okna całkiem zasłoniętego, np. grą. Tego nie udało się odtworzyć poza ekranem.
- **Restart sterownika karty kończy udostępnianie** z komunikatem i trzeba kliknąć jeszcze
  raz. Automatyczne wznowienie w 3 z 6 prób zostawiało 1 kl/s aż do zamknięcia aplikacji.
- **Skrócenie kolejki wysyłania ekranu (`WebRTC-ProbingScreenshareBwe`) też usuwa to
  opóźnienie, ale zapycha łącze:** przy 10 Mb/s głos czeka do 0,3 s i giną pakiety.

**Co zostało:**

- **AMD, Intel, cały monitor i HDR.** Nie sprawdzone. Kolumna „koder” w tabeli pod
  `Ctrl+Shift+D` powie, czy u kogoś koduje karta.
- **AV1 na karcie.** Lepszy obraz przy tym samym łączu, ale tylko na nowych kartach
  i w Chromium na Windows domyślnie wyłączone. H.264 i tak musi zostać jako zapas.
- **Po każdym podniesieniu Electrona** zmierzyć od nowa płynność w 1080p i 4K, opóźnienie
  przy tekście oraz kolory u widza przy źródle większym niż wybrana rozdzielczość.
  Udostępnić też okno 1920×1081: jeśli Chromium samo włączy tę funkcję, `fastCapture`
  będzie fałszem, nikt nie utnie nieparzystego piksela i okno aplikacji padnie.

**ZMIERZONE (zadanie 9) — obciążenie przy ekranie i kamerze naraz.** To była
jedyna odłożona niewiadoma, od której zależało, czy w ogóle wracać do tematu:
czy VP8/libvpx jest *realnym* wąskim gardłem, czy tylko podejrzeniem bez dowodu.
Pomiar jest **sprzed przejścia ekranu na kartę**: dziś dotyczy już tylko kamery.

*Metoda* (skrypt `companion-app/e2e/obciazenie.mjs`, `npm run e2e:obciazenie`
w `companion-app`): jeden nadawca (A, ekran + kamera) i jeden odbiorca (B) w
tym samym kanale — odbiorca jest konieczny, bo `LobbySession.callPeer`
(`session.ts`) zaczyna kodować dopiero, gdy ma komu wysłać ofertę. Kamera
fizyczna niepotrzebna: `--use-fake-device-for-media-stream` (Uwaga: atrapa
oddaje ~20 kl/s niezależnie od żądanego FPS — to pułap ŹRÓDŁA, nie kodera;
`framesPerSecond` kamery w wynikach poniżej NIE świadczy o wydajności kodera).
Ekran i kamera to dwa niezależne `RTCPeerConnection` (`connectionKey`) —
rozróżnione po `degradationPreference` (`maintain-resolution` = ekran,
`maintain-framerate` = kamera; ustawiane w `applyEncoding()`), NIE po
rozdzielczości, bo w wariancie 2 obie
ścieżki mają 1920×1080. Po 20 s rozbiegu, w oknie 20 s: `getStats()` na
połączeniach nadawcy (`encoderImplementation`, `framesPerSecond`,
`qualityLimitationReason`) oraz CPU przez PowerShell —
`Get-Process -Id <drzewo PID>` zsumowane po `.CPU` (sekundy procesora od
startu procesu), DELTA na końcach okna / długość okna = "rdzenie-równoważnik"
(1.0 = jeden wątek zajęty w 100% przez całe okno). Drzewo PID-ów to
rekurencja po `ParentProcessId` (WMI) zaczynająca się od PID-u głównego
procesu KONKRETNEJ instancji (`a.pid`/`b.pid` ze `spawn()`) — stąd CPU
nadawcy i odbiorcy policzone OSOBNO, nie jako jedna zlepiona liczba za całą
maszynę. Maszyna testowa: RTX 4070, 32 wątki logiczne — pułap CPU tej maszyny
jest wysoki, więc liczby bezwzględne poniżej NIE przekładają się wprost na
słabszy sprzęt użytkownika (patrz "czego nie zmierzono").

| | Wariant 1: kamera 720p30 | Wariant 2: kamera 1080p60 |
|---|---|---|
| Ekran — `encoderImplementation` | `libvpx` | `libvpx` |
| Ekran — `framesPerSecond` | 57 | 57 |
| Ekran — `qualityLimitationReason` | `none` | `none` |
| Ekran — rozmiar / bitrate docelowy | 1920×1080 / ~4,6 Mb/s | 1920×1080 / ~5,5 Mb/s |
| Kamera — `encoderImplementation` | `libvpx` | `libvpx` |
| Kamera — `framesPerSecond`* | 20 | 20 |
| Kamera — `qualityLimitationReason` | `none` (po rozbiegu) | `bandwidth` przy 20s rozbiegu → `none` przy ~41s |
| Kamera — rozmiar / bitrate docelowy | 1280×720 / 2,5 Mb/s (sufit) | 1920×1080 / 2,5 Mb/s (sufit) — **po dłuższym rozbiegu** |
| CPU NADAWCY (rdzenie-równoważnik) | **0,90** (18,98 s CPU / 21,1 s okna) | **1,38** (29,27 s CPU / 21,2 s okna) |
| CPU ODBIORCY (rdzenie-równoważnik) | 0,16 | 0,04 (odbiorca zmierzony tylko dla kontekstu, jednorazowo — duży rozrzut między przebiegami, patrz niżej) |

*\*fps kamery ograniczone przez atrapę urządzenia (~20 kl/s), nie przez koder — patrz wyżej.*

**Co to potwierdza:**

- **Obie ścieżki nadawcze kodują programowo** (`libvpx`) jednocześnie —
  odpowiedź na pytanie z tego zadania jest jednoznaczna: tak, VP8 idzie
  programowo na obu strumieniach naraz, nie ma tu żadnego sprzętowego
  przyspieszenia.
- **Koszt CPU jest realny i mierzalny**: ~0,9 rdzenia dla kamery 720p30,
  ~1,4 rdzenia dla kamery 1080p60 (+~53% za samo podniesienie rozdzielczości
  kamery, przy niezmienionym ekranie). To NIE jest szum pomiarowy — różnica
  powtarza się w oczekiwanym kierunku (więcej pikseli do zakodowania = więcej
  CPU) i jest dużo większa niż typowy rozrzut między próbkami.
  Na maszynie testowej (32 wątki) to wciąż mały ułamek całkowitej mocy —
  ale samo "programowy VP8 kosztuje ~1-1,5 wątku" to twardy fakt, nie domysł.
- **Ekran nie traci FPS od dołożenia kamery**: 57 kl/s w OBU wariantach,
  `qualityLimitationReason: none` — na tej maszynie drugi strumień nie
  odbija się na płynności pierwszego. To NIE potwierdza starej obserwacji
  („40–55 fps zamiast 60”) — możliwe, że pochodziła sprzed
  wprowadzenia jawnego `maxBitrate`/`degradationPreference` w `session.ts`,
  albo z innego sprzętu; nie sprawdzaliśmy, która to przyczyna.
- **Sufit `CAMERA_BITRATE_KBPS` przy 1080p60 rzeczywiście dusi rozdzielczość
  na starcie** — dokładnie to, co zgłosił recenzent. Przy 20 s rozbiegu
  kamera siedziała jeszcze na 1280×720 z `qualityLimitationReason: bandwidth`,
  mimo żądanych 1920×1080; dopiero koło 41 s doszła do pełnej rozdzielczości
  i `qualityLimitationReason` spadło do `none`. Efekt jest więc PRZEJŚCIOWY
  (dłuższy rozbieg niż przy 720p, nie trwałe zablokowanie), ale realny —
  i nie dotyka ekranu, bo to niezależne połączenie z niezależnym bitrate.

**Czego NIE zmierzono (nie zgadujemy, więc wprost):**

- **Słabszego sprzętu.** Cały pomiar to jedna maszyna dev (RTX 4070,
  32 wątki logiczne). "0,9–1,4 rdzenia" na tej maszynie to promil mocy; na
  2–4-rdzeniowym laptopie użytkownika końcowego byłby to duży ułamek —
  i TEGO w ogóle nie sprawdziliśmy. To jedyna naprawdę otwarta niewiadoma po
  tym zadaniu.
- **Realnej kamery fizycznej.** Atrapa (`--use-fake-device-for-media-stream`)
  ogranicza kamerę do ~20 kl/s niezależnie od ustawień, więc `framesPerSecond`
  kamery w tabeli wyżej NIE mówi nic o tym, jak zachowałby się koder przy
  prawdziwym źródle 30/60 kl/s. `encoderImplementation` i CPU kodowania per
  klatka powinny być takie same (koder nie wie, skąd klatka przyszła), ale to
  założenie, nie pomiar.
- **Powtarzalności.** Każdy wariant zmierzony JEDNORAZOWO (jeden przebieg
  20 s rozbiegu + 20 s okna). CPU odbiorcy różniło się między wariantami
  (0,16 vs 0,04) w sposób, który wygląda na szum międzyprzebiegowy, nie
  efekt ustawień — nie ma tu przedziału ufności, więc traktować liczby
  odbiorcy jako orientacyjne, nie rozstrzygające.
- **Realnego odczytu z Menedżera Zadań.** Zamiast klikania użyto
  `Get-Process`/WMI (uzasadnienie metody wyżej) — liczby to sekundy CPU per
  proces, nie procent z paska w Menedżerze Zadań, więc nie da się ich wprost
  porównać z tym, co pokazałby GUI.

**Co z tego dalej obowiązuje:** koszt kamery i jej rozbieg przy 1080p60, bo kamera
nadal idzie przez `libvpx`. Ekran liczy już karta, więc dawny werdykt („temat
niepilny”) stracił znaczenie.

---

## 2. Dźwięk z wybranej aplikacji (jak w Discordzie)

**Czego chcemy:** wybierasz okno, leci dźwięk **tylko z tej aplikacji** — nie
cały miks systemowy. Dziś przy `audio: 'loopback'` do streamu trafia wszystko,
łącznie z TeamSpeakiem, więc rozmówca słyszy sam siebie.

**Dlaczego nie da się tego dzisiaj:** Electron i Chromium udostępniają wyłącznie
`loopback` — miks całego systemu. Nie ma API na pojedynczy proces.

**Jak to jest możliwe:** Windows 10 2004+ ma **Process Loopback API**
(`ActivateAudioInterfaceAsync` z `VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK`),
pozwalające przechwycić dźwięk konkretnego drzewa procesów bez sterownika
jądrowego. Discord robi to własnym modułem natywnym.

**Co trzeba zbudować:**

1. ~~Natywny dodatek Node (C++/N-API) z WASAPI process loopback — przyjmuje PID,
   zwraca strumień PCM.~~ **ZROBIONE** — `audio-native/`, 9 testów + sprawdzian
   w Electronie. Ten sam `.node` działa w Node i w Electronie bez przebudowy.
2. ~~Przekazanie PCM z main process do renderera.~~ **ZROBIONE** — `MessagePort`
   z `MessageChannelMain`, port wędruje do renderera przez `window.postMessage`
   z preloada. Sprawdzone w wersji dev i **spakowanej**:
   `npm run e2e:audio` → 100 pakietów, 48 000 ramek na sekundę.
3. ~~Zamiana PCM na `MediaStreamTrack`.~~ **ZROBIONE**, ale **inaczej niż tu
   planowano**: nie `AudioWorklet`, tylko `MediaStreamTrackGenerator` +
   `AudioData` (Insertable Streams). Sprawdzone sondą, że w Electronie 33.4.11
   działa. Zysk: znaczniki czasu podajemy jawnie, więc synchronizacja z obrazem
   jest nasza, a nie wynikiem tego, kiedy zdążyliśmy dosypać próbek. `AudioWorklet`
   zostaje jako droga zapasowa (opisana w `renderer/env.d.ts`), gdyby API
   zniknęło z przyszłego Chromium. `SharedArrayBuffer` i tak odpadał —
   `crossOriginIsolated` jest `false`.
4. ~~Powiązanie wybranego okna z PID.~~ **ZROBIONE** — `pidForWindow` w module
   natywnym. Id źródła z `desktopCapturer` ma postać `window:<HWND>:0`, więc ta
   liczba to gotowy uchwyt okna; PID bierze `GetWindowThreadProcessId`.

**Stan: dźwięk z wybranej aplikacji działa.** Wybranie *okna* z zaznaczonym
dźwiękiem daje ścieżkę audio z tylko tego procesu — TeamSpeak nie wchodzi już
do miksu, więc rozmówca nie słyszy sam siebie. Sprawdzone w wersji dev
i spakowanej (`npm run e2e:audio`): 264 pakiety PCM, 99 pakietów RTP po drugiej
stronie połączenia.

**Czego jeszcze nie sprawdziliśmy:**

- **Odsłuchu uchem.** E2E dowodzi, że dane płyną, nie że brzmią poprawnie.
  Trzeba raz przetestować we dwóch: czy słychać grę, czy nie ma echa z TS3
  i czy dźwięk trzyma się obrazu przez dłuższy czas.
- **Ścieżki przez interfejs.** Testy pokrywają moduły, a e2e wywołuje API
  bezpośrednio. Samo klikanie w UI (wybór okna + zaznaczenie dźwięku) sprawdza
  na razie tylko typecheck.
- **Udostępnianie ekranu** zostaje na starym miksie systemowym — ekran nie
  należy do żadnego procesu, więc echo z TS3 tam dalej będzie.

**POTWIERDZONE, ze API dziala** — patrz `audio-native/` i pomiary w jego README.
Proces grajacy: 476 032 niezerowych probek. Proces cichy w tym samym czasie: 0.
Czyli przechwytywanie jest realnie per-proces.

**Pułapka na krok 4:** nieistniejący PID **nie** daje błędu — Windows aktywuje
loopback i podaje ciszę w nieskończoność. Złe mapowanie okna na PID objawi się
więc niemym streamem, a nie wyjątkiem. Konstruktor `AudioCapture` sam sprawdza
proces przez `OpenProcess`, ale mapowanie i tak trzeba zweryfikować osobno.

**Pakowanie modułu natywnego** (ustalone przy kroku 2, żeby nie odkrywać tego
przy wydaniu): `file:` daje symlink poza katalog projektu, a electron-builder
odmawia pakowania czegokolwiek spoza niego. Stąd `install-links=true`
w `companion-app/.npmrc` (prawdziwa kopia) i `asarUnpack` na `**/*.node`
(bibliotek natywnych nie da się wczytać z wnętrza asara). Kopia nie odświeża
się sama po przebudowaniu modułu i `npm install --force` tego nie naprawia —
robi to `npm run sync:native`, wpięty w `package` i `installer`.

**Szacunek:** to największy pojedynczy kawałek pracy w tym projekcie — natywna
kompilacja, osobne buildy pod architektury, sporo miejsc na błędy trudne do
zdiagnozowania. Nie ma sensu zaczynać, dopóki nie działa prostsza wersja.

**Obejście na teraz:** wybór urządzenia wejściowego zamiast miksu systemowego
(Stereo Mix / VB-Cable / VoiceMeeter). Użytkownik raz konfiguruje routing w
Windows, kierując grę na wirtualny kabel, a TeamSpeaka zostawiając na
głośnikach. Po naszej stronie to tylko lista urządzeń i `deviceId` w
`getUserMedia` — kilka godzin zamiast tygodni.

---

## 3. Następne zadania (ustalone 2026-08-07)

Kolejność jest celowa — punkt 1 usuwa problem powtarzalny, reszta to pojedyncze
usprawnienia. Świadomie odrzucone przez właściciela projektu: kodowanie na GPU
(CPU zostaje), sufit bitrate kamery (jest dobrze), dźwięk (działa poprawnie).

### 3.1 Automatyczna aktualizacja aplikacji — ZROBIONE (2026-08-07)

`electron-updater` + GitHub Releases. Sprawdzanie przy starcie, pobieranie w
tle, instalacja po zamknięciu okna (`autoInstallOnAppQuit`). Sesja
udostępniania **w toku** nie jest przerywana (patrz zastrzeżenie o instalacji
tuż po zamknięciu okna niżej, w „Czego nie zrobiono"). Spec:
`docs/superpowers/specs/2026-08-07-auto-update-design.md`.

**Rzecz, której nie było w planie, a okazała się sednem zadania:** podczas
autoaktualizacji TeamSpeak ZAWSZE działa — bo to on uruchomił aplikację — więc
`ts3_screenshare.dll` jest załadowany i zablokowany. Dotychczasowy
`installer.nsh` pokazywał wtedy `MessageBox` RETRY/CANCEL, a `MessageBox` w NSIS
wyświetla się także przy `/S`: cichy instalator wisiałby przy każdym update.

Rozwiązanie: załadowanego DLL nie da się **nadpisać**, ale da się go
**przemianować** (sprawdzone, `npm run e2e:dll-swap`). Stary plik idzie na
`.old`, nowy ląduje pod właściwą nazwą, a TeamSpeak przełącza się na niego przy
następnym starcie. Rozgałęzienie w instalatorze idzie po faktycznej blokadzie
pliku, nie po trybie `/S`, więc instalacja ręczna przy zamkniętym TS3 działa
dokładnie jak wcześniej.

**Pułapka, która o mało nie umknęła:** zabezpieczenie samego `customInit` nie
wystarczyło. Przy każdej instalacji electron-builder uruchamia stary
deinstalator przez `ExecWait … /S` (`installSection.nsh` → `installUtil.nsh`)
i **czeka na niego**, a `customUnInit` był niezabezpieczony — więc `MessageBox`
wyskakiwał tam i wieszał aktualizację, zanim w ogóle doszło do podmiany DLL.
Oba makra muszą być wyciszone przy `IfSilent`. Że to znana pułapka, widać po
samym electron-builderze: swój własny `MessageBox` zabezpiecza przez
`/SD IDCANCEL` (`installUtil.nsh:219`).

Poprawka działa dopiero dla deinstalatorów zbudowanych po niej — cicha
aktualizacja *z* wersji sprzed poprawki uruchomiłaby stary, niezabezpieczony
deinstalator. Nas to nie dotyczy: 0.1.0 nie ma w ogóle `electron-updatera`, więc
pierwsza autoaktualizacja to dopiero 0.2.0 → 0.3.0, a deinstalator 0.2.0
poprawkę już ma.

**Czego nie zrobiono:**

- **Restartu aplikacji z instalatora.** Argumenty `--ts3-server` / `--channel` /
  `--nick` przychodzą od wtyczki przez `CreateProcessW`; aplikacja wskrzeszona
  przez instalator dostałaby pustą linię poleceń i wstała poza kanałem.
- **Wersjonowania wtyczki.** Obie części jadą w jednym instalatorze, więc nie
  mają jak się rozjechać.
- **Podpisu kodu.** SmartScreen dalej ostrzega przy instalacji (patrz § 4).
- **Sprawdzenia na prawdziwej aktualizacji między dwoma wydaniami.** Przebieg
  0.2.0 → 0.3.0 z prawdziwym GitHubem czeka na pierwsze wydanie. Zamknięte
  natomiast (2026-08-09, pełny cykl RED→GREEN na maszynie deweloperskiej):
  - `npm run e2e:dll-swap` — 5/5 asercji na prawdziwym pliku wtyczki;
  - `npm run e2e:silent-install` na instalatorze **sprzed** poprawki: wisiał
    pełne 180 s i został ubity, nic nie zapisał (**RED**);
  - ten sam sprawdzian na instalatorze **po** poprawce: oba przebiegi kod
    wyjścia 0, `.old` ze starą zawartością, drugi przebieg bez zwalniania
    blokady też przeszedł (**GREEN**).

  Po drodze potwierdziło się empirycznie ograniczenie opisane wyżej:
  **zarejestrowany deinstalator 0.1.0 nie ma poprawki**, więc do stanu GREEN
  trzeba było raz zainstalować 0.2.0 przy zamkniętym TeamSpeaku. To jest ta
  sama ręczna instalacja, którą i tak muszą przejść wszyscy — instalator sam
  mówi „zamknij TeamSpeaka", więc nie wymaga niczego ponad zwykłą uwagę.
- **Nowa dziura po wyciszeniu nagu w cichej deinstalacji.** Zanim wyciszono
  `customUnInit` (poprzedni fix z tej samej serii), `Uninstall.exe /S` przy
  działającym TeamSpeaku pokazywał `MessageBox` i się zatrzymywał — teraz nie
  pokazuje niczego i leci dalej: kasuje `ts3-screenshare.path` (uda się) i
  **nie kasuje zablokowanego DLL** (nie uda się, TS3 go trzyma). Zostaje
  osierocona wtyczka, którą TS3 dalej ładuje, mimo że aplikacji już nie ma.
  Świadoma wymiana jednego zachowania na drugie, nie przeoczenie. Ryzyko jest
  małe: Windows Settings woła `UninstallString` **bez** `/S`, więc zwykła
  deinstalacja z Panelu sterowania dalej pokazuje nag — `/S` z ręki to
  scenariusz skryptowy.
- **Instalacja tuż po zamknięciu okna a nowa sesja w tym samym momencie.**
  Instalator odpalony po wyjściu z aplikacji przechodzi przez
  `allowOnlyOneInstallerInstance.nsh`, który przy fladze `--updated` po
  sekundzie ubija znaleziony proces aplikacji bez dialogu. Teoretyczny
  scenariusz: zamknięcie lobby → cicha instalacja rusza → w ciągu paru sekund
  klik „Udostępnij ekran" → nowe okno znika bez wyjaśnienia. Zastrzeżenie: ta gałąź NSIS jest poprzedzona
  sprawdzeniem, czy rodzicem instalatora nie jest sama aplikacja — jeśli
  proces rodzica jeszcze żyje, może się w ogóle nie wykonać. **Tego nie
  zweryfikowano empirycznie.**

### 3.2 / 3.3 / 3.4 Uczciwa informacja o kłopotach z połączeniem — ZROBIONE (2026-08-09)

Trzy zadania okazały się jednym problemem: **komunikaty o kłopotach z
połączeniem nie miały gdzie się pokazać**. Spec:
`docs/superpowers/specs/2026-08-09-diagnostyka-polaczenia-design.md`.

Jeden pasek pod nagłówkiem pokazuje najważniejszy aktywny problem i gaśnie sam,
gdy przyczyna ustaje. Priorytet: budzenie serwera → nieosiągalna osoba →
zatkane łącze.

**Co się okazało przy sprawdzaniu stanu zastanego:**

- **3.4 było już w połowie zrobione, ale niewidoczne.** `session.ts` wykrywał
  `connectionState === 'failed'` i wołał `onError`, ale `LobbyView` renderował
  `state.error` wyłącznie przy `connection === 'error'` — przy awarii
  pojedynczego połączenia komunikat powstawał i przepadał.
- **3.3 wypadło lepiej, niż zakładaliśmy.** Nagłówek pokazywał „Łączenie
  z kanałem…", więc to nie był niemy spinner. Ale `SignalingClient.connect` nie
  miał limitu czasu — przy serwerze, który nigdy nie odpowie, aplikacja czekała
  bez końca. Doszedł limit 90 s.
- **Rozbieg przed oceną łącza to 45 s, nie 30 s.** Pomiar z § 1 pokazał, że
  `qualityLimitationReason` wraca do `none` dopiero koło 41 s od startu
  strumienia. Przy 30 s rozbiegu i 10 s debounce'u pasek mignąłby przy każdym
  starcie kamery 1080p60.

**Dwie pułapki złapane w przeglądzie, nie w planie** — obie pouczające, bo
następna osoba wpadnie w nie tak samo:

- **`RTCPeerConnection.close()` nie emituje `connectionstatechange`.** Plan
  zakładał, że zamknięcie połączenia samo wyczyści wpis o awarii z rejestru
  przez ten sam nasłuch, który go tam wstawił. Specyfikacja WebRTC 1.0 mówi
  wprost: ustawienie stanu na `'closed'` **nie** wywołuje zdarzenia. Bez
  jawnego czyszczenia w `closeIncoming` i `dropOutgoing` (`session.ts`)
  komunikat „nie udało się połączyć z X" wisiałby długo po tym, jak X po
  prostu przestał nadawać — czyli dokładnie ta klasa błędu, którą zadanie
  miało usunąć.
- **Rozbieg musi się restartować przy zmianie zestawu strumieni, nie tylko
  przy starcie nadawania.** Pierwsza wersja `useConnectionHealth` sprowadzała
  rodzaje strumieni do wartości logicznej „nadajemy / nie nadajemy". Skutek:
  włączenie kamery po 45 s nadawania ekranu nie zerowało rozbiegu, więc własny
  ramp-up kamery był brany za zatkane łącze. Przyjęty koszt poprawki:
  włączenie albo wyłączenie kamery ucisza ostrzeżenie o łączu na kolejne 45 s.
  Wybrano chwilową ciszę zamiast fałszywego oskarżenia.

**Czego nie zrobiono:**

- **`qualityLimitationReason: 'cpu'`** — inny problem i inna rada.
- **TURN.** Ta zmiana ma dopiero dostarczyć informacji, czy problem realnie
  u kogoś występuje. Do czasu zgłoszeń zostaje sam STUN.
- **Sprawdzenia na realnie zatkanym łączu.** Logika ma testy jednostkowe, ale
  nikt nie widział tego paska przy prawdziwie przeciążonym uploadzie — do
  potwierdzenia przy pierwszej sesji we trzech.
- **Nikt nie widział tego paska na ekranie.** Cała funkcja jest zweryfikowana
  testami jednostkowymi czystej logiki (12 przypadków), przeglądem kodu
  i budową — ale komponentów Reacta nie da się w tym repo przetestować
  jednostkowo (brak jsdom), a aplikacji świadomie nie uruchamiano. Wygląd,
  kolor i umiejscowienie paska czekają na pierwsze uruchomienie przez
  właściciela projektu. Najłatwiej wywołać stan „serwer się budzi": nie
  używać aplikacji przez 15 minut, potem wejść do kanału.

### Widać, jak im idzie — jakość odbioru u widzów (0.3.1, 2026-08-10)

Przy każdej osobie, która nas ogląda, stoi kropka: obraz dochodzi bez zacięć,
zacina się, albo jeszcze nie wiadomo. Spec:
`docs/superpowers/specs/2026-08-10-jakosc-odbioru-u-widzow-design.md`.

**Rozstrzygnięcie, od którego wszystko zależy: mierzymy OBRAZ, nie łącze.**
Własne FPS i bitrate mówią „czy koduję", strata pakietów mówi o łączu — a obraz
potrafi zacinać się od słabego procesora widza przy zerowej stracie pakietów,
albo nie zacinać się mimo strat, bo WebRTC nadrobił je retransmisją. Jedyne
miejsce, w którym istnieje odpowiedź na pytanie „czy się zacina", to odbiornik.
Dlatego widz sam raportuje `totalFreezesDuration` ze swojego `inbound-rtp`.

**Zgodność wstecz wyszła za darmo.** Wiadomość `signal` niesie nieprzezroczysty
payload, więc raport jedzie tą samą drogą co SDP i kandydaci ICE — zero zmian
w serwerze i w protokole. Payload celowo **nie zawiera pola `stream`**:
starsze klienty routują nieznany rodzaj payloadu przez
`connectionKey(from, payload.stream)`, więc bez tego pola klucz nigdy nie pasuje
i wiadomość jest po cichu ignorowana. Z tym polem stary klient próbowałby dodać
`undefined` jako kandydata ICE.

**Pasek odzywa się przy jednym warunku:** wszyscy widzowie mają „słabo" i jest
ich co najmniej dwóch. Przy jednym widzu nie da się odróżnić „moje łącze" od
„jego komputer", więc informacja zostaje przy nazwisku.

**ZMIERZONE (zadanie 7) — raporty dolatują, cały łańcuch potwierdzony.** Pomiar
(`npm run e2e:jakosc`) uruchamia dwie instancje aplikacji w jednym kanale —
jedna nadaje ekran, druga ogląda — i podsłuchuje sygnał `quality` bezpośrednio
na `WebSocket.send` u widza, a kropkę czyta z DOM u nadawcy. W 25-sekundowym
oknie doleciały **cztery raporty**, `windowMs` wyniosło kolejno 5000, 4999,
5009 i 4997 ms — czyli dokładnie zamierzone 5 s (`QUALITY_REPORT_INTERVAL_MS`),
mimo że okno liczy się z zegara, a nie ze stałej. `frozenMs` było zerowe na
każdym z czterech raportów, co na łączu lokalnym (obie instancje na tej samej
maszynie, `--use-fake-device-for-media-stream`) jest oczekiwane. U nadawcy
kropka miała klasę `peers__quality--ok` i tytuł „Obraz dochodzi bez zacięć" —
czyli potwierdzony jest **cały łańcuch**: odczyt `getStats()` u widza →
sygnalizacja → stan u nadawcy → wyrenderowana kropka.

**Czego nie zrobiono:**

- **`framesDropped` i `jitter`** — jedna miara wystarczy; dwie wymagają dwóch
  progów i dwóch uzasadnień.
- **Historii jakości w czasie** — wskaźnik odpowiada na pytanie „jak jest teraz".
- **Automatycznego obniżania jakości** przy zacinaniu. Najpierw informacja,
  potem ewentualnie decyzja za użytkownika.
- **Sprawdzenia, czy próg 5% odpowiada temu, co widać okiem.** Pomiar
  potwierdza mechanikę — raporty dolatują, niosą sensowne liczby, kropka
  reaguje — na łączu lokalnym, gdzie zerowe zamrożenia były oczekiwane. Nic
  to nie mówi o tym, jak próg zachowa się przy realnie zatkanym łączu. Do
  potwierdzenia przy pierwszej sesji we trzech.
- **Okno migracji 0.3.0 → 0.3.1.** `allViewersStruggling` wymaga, żeby
  KAŻDY widz miał „słabo" — a widz, który nie zaktualizował aplikacji do
  0.3.1, nigdy nie wyśle raportu jakości, więc jego kropka zostaje „brak
  danych" na zawsze. Skutek: przy nadawaniu do kilku osób, z których choć
  jedna stoi na starszej wersji, pasek „Obraz zacina się u wszystkich
  widzów" nie odezwie się NIGDY, choćby pozostali realnie stali w miejscu.
  Zachowanie jest zgodne ze specem („nie krzyczymy o czymś, czego nie
  zmierzyliśmy") i degradacja jest łagodna — kropka przy nazwisku dalej
  działa poprawnie dla osób na nowej wersji — więc kod zostaje bez zmian.
  Ale to realne ograniczenie pierwszego wieczoru po wydaniu, dopóki nie
  wszyscy się zaktualizują.

### Panel uczestników i animacje (0.3.2, 2026-08-12)

Krążki z inicjałami, plakietki stanu zamiast 13-pikselowych emoji, podział listy
na „Nadają" i „W kanale", animacje startu i końca transmisji. Spec:
`docs/superpowers/specs/2026-08-12-panel-uczestnikow-i-animacje-design.md`.

**Kropka jakości z 0.3.1 zniknęła** — jej informacja przeszła do plakietki
„Ogląda · płynnie / zacina". To przeprowadzka, nie wycofanie funkcji.

**Rzecz, która okazała się sednem:** animacja wyjścia w Reakcie nie ma czego
animować, bo element znika z DOM-u w tej samej klatce, w której wypada z listy.
Stąd `src/shared/leaveTransition.ts` — reduktor trzymający wychodzące elementy
jeszcze przez 400 ms, na ich dawnych pozycjach. Jest generyczny PO ELEMENCIE,
a nie po kluczu, bo kafelek musi dogasać z tym samym `MediaStream` — inaczej
zamiast obrazu gasłby czarny prostokąt.

**Animacje wejścia nie mają ani jednego zegara:** uruchamia je dobór `key`.
Krążek pulsuje, bo jego `key` zawiera `isStreaming`; plakietka ma `key` równy
samemu `kind` CELOWO bez `quality`, inaczej podskakiwałaby przy każdym raporcie
jakości, czyli co pięć sekund.

**Zegara nie ma tylko wejście.** Wyjście już ma — `useLeaveTransition` — i to
w nim recenzja znalazła najpoważniejszy błąd tego wydania: zależnością efektu
budzącego była flaga `hasLeaving` („coś jeszcze wygasa"), a nie termin
wybudzenia. Gdy drugi element zaczynał wygasać, zanim pierwszy skończył,
flaga się nie zmieniała, więc React pomijał efekt i nikt nie planował budzika
dla późniejszego terminu — element zostawał w DOM-ie na zawsze. Poprawka:
`nextDeadlineAt` liczy najwcześniejszy termin ze wszystkich wygasających i to
on jest zależnością efektu, więc każde przesunięcie terminu przeplanowuje
budzik na nowo.

**Odrzucone:** View Transitions API (Chromium 130 je ma i załatwiłoby nawet
przejazd wiersza między sekcjami, ale robi migawkę całego dokumentu — z żywym
`<video>` grozi to mrugnięciem czarną klatką, i nie da się tego przetestować
bez przeglądarki). Przejazd wiersza między sekcjami został więc natychmiastowy.

**Dług spłacony przy okazji:** `vitest.config.ts` z aliasem `@shared`.

**Dwie kolizje nazw, obie ten sam błąd w dwie strony.** Usunięcie `.peers__you`
rozjaśniło napis „(Ty)" na kafelkach wideo, bo `StreamTile` pożyczał sobie klasę
panelu — stąd własna `.tile__you`. Potem nowe plakietki nazwano `.badge`, a ta
klasa już istniała i należała do `PreviewPane` (metadana „1920×1080 · 30 FPS"),
więc zrobiła się indygowa, pigułkowata i zaczęła wskakiwać animacją — stąd
`.participant__badge`. Wniosek na przyszłość: **nazwa klasy należy do rodziny
komponentu**, a nowa klasa wymaga sprawdzenia, czy ktoś już jej nie używa.

**Znane ograniczenia, świadomie zostawione w 0.3.2** (wyszły z przeglądu
końcowego, żadne nie blokowało wydania):

- **Puls krążka i wejście kafelka grają przy każdym przemontowaniu**, nie tylko
  przy faktycznej zmianie stanu. Zwinięcie i rozwinięcie panelu odmontowuje
  wszystkie wiersze, więc po rozwinięciu krążki pulsują, jakby wszyscy właśnie
  zaczęli nadawać; powrót z powiększenia odbija pozostałe kafelki. To cena
  mechanizmu „animacja przy montowaniu, bez ani jednego zegara" — naprawa
  wymaga pamiętania poprzedniego stanu, czyli tego, czego ten mechanizm miał
  uniknąć.
- **Licznik w pasku tytułowym liczy prawdę, panel i siatka liczą to, co widać.**
  Przez 400 ms po zakończeniu ostatniej transmisji pasek mówi już „Nikt nie
  nadaje obrazu", a na scenie stoi wygaszający się kafelek. Rozjazd jest
  zamierzony (siatka nie ma przeskakiwać w połowie animacji), ale nierówny.
- **Powiększony kafelek, który kończy transmisję, mruga** — jedna klatka na
  całej scenie, potem wpada w siatkę w połowie wygaszania. Kliknięcia są
  zablokowane, ale fokus klawiaturą nie.
- **„Ogląda · płynnie" może stać obok „Brak połączenia"** nawet 15 sekund:
  nieosiągalność liczy się ze stanu `RTCPeerConnection`, a ostatni raport
  jakości starzeje się dopiero po `QUALITY_STALE_AFTER_MS`. Do rozstrzygnięcia,
  czy `unreachable` ma degradować jakość do „nie wiadomo".
- **`e2e/panel-uczestnikow.mjs` sprawdza sekcję i plakietkę niezależnie**, nie
  po tym samym wierszu. Dziurę zasłania test jednostkowy podziału na sekcje.

Ustawienia (szufladka nad obrazem, karty, segmenty, suwak bitrate) oraz
powiadomienia w rogu przy wejściu i wyjściu osoby zostały ODŁOŻONE bez
numeru wydania: 0.3.3 przejęły zgłoszenia z sekcji 5, które właściciel uznał za
pilniejsze. Wracają po kawałkach C i D.

## 5. Zgłoszenia po kilku miesiącach używania 0.3.2 (2026-10-13)

Siedem rzeczy od właściciela projektu, rozłożonych na cztery niezależne
kawałki, bo mieszanie ich w jedno wydanie skończyłoby się tym, że żadna nie
zostałaby zrobiona porządnie:

| | Co | Zgłoszenia |
|---|---|---|
| **A** | Lagowanie, gdy aplikacja działa obok gry | 2 |
| **B** | Panel diagnostyczny i wskaźniki zużycia | 6, 7 |
| **C** | Powrót do lobby i zacinanie transmisji | 1, 3 |
| **D** | Chowanie strumieni i układ ekranów | 4, 5 |

### Sprostowanie zgłoszenia 4 (2026-10-15, od właściciela)

„Możliwość wyłączenia swojego udostępnianego ekranu lub kamerki" NIE znaczy
zakończenia transmisji. Znaczy: **transmisja leci dalej, ale swój własny
kafelek znika z MOJEJ siatki**, bo podczas oglądania innych nie trzeba
patrzyć na podgląd siebie.

Było to przeczytane błędnie jako „zakończ udostępnianie" i ważne jest, żeby
nie wrócić do tej pomyłki: przycisk kończący transmisję **już istnieje**
(„Zakończ udostępnianie" w `LobbyView`), więc zbudowanie go po raz drugi nie
rozwiązałoby niczego.

W tym świetle zgłoszenia **4 i 5 są jedną rzeczą**, nie dwiema: sterowaniem
tym, co widzisz w swojej siatce — własny podgląd, cudze strumienie, układ.

Kolejność A → B → C → D, z jednym zastrzeżeniem, które wyszło w praniu:
**B jest przyrządem pomiarowym dla A i C**, a nie tylko wygodną kolejnością.

### A — lagowanie obok gry: hipoteza ODRZUCONA (2026-10-13)

Pierwsza diagnoza wyglądała mocno i była błędna. W oknie produkcyjnym brakuje
`backgroundThrottling: false` oraz flag `--disable-backgrounding-occluded-windows`
i `--disable-renderer-backgrounding`, które nasz własny harness e2e ma od dawna
z komentarzem o dławieniu zasłoniętego renderera. Wniosek wydawał się oczywisty.

**Nie przeżył pomiaru.** Osiem przebiegów `npm run e2e:dlawienie` na bezczynnej
maszynie — minimalizacja oraz prawdziwe zasłonięcie okna drugim oknem — dało od
98% do 139% tempa widocznego okna. Jedyny przebieg pokazujący spadek (61%) nie
powtórzył się ani razu. Zegary chodziły równo wszędzie: 1000–1014 ms przy
nominalnym tysiącu.

Dwie pomyłki warte zapamiętania, obie moje:

- **Pierwsza wersja pomiaru sprawdzała nie tę ścieżkę, co trzeba.** Flaga
  dotyczy okien ZASŁONIĘTYCH, a skrypt minimalizował okno — w Chromium to
  osobna ścieżka, której ta flaga nie dotyka.
- **Nie zapytałem, GDZIE stoi to okno.** Dopytałem „co laguje", a sedno było
  w czymś, o co nie spytałem: okno stoi na **drugim monitorze i jest widoczne
  cały czas**. Żadnego dławienia w tle u zgłaszającego nie ma. Cała ścieżka
  dochodzenia była obok problemu.

**Flagi świadomie NIE zostały wprowadzone.** Nie ma dowodu, że pomagają, a obie
mają koszt dokładnie tam, gdzie boli: każą składać obraz i mielić zegary, choć
nikt nie patrzy, czyli zabierają zasoby grze.

Co zostało w repozytorium: `npm run e2e:dlawienie` (zasłania okno jednej
instancji oknem drugiej, mierzy osobno zegary, dekodowanie i rysowanie) oraz
`npm run e2e:sesja` (próbkuje OBIE strony naraz podczas prawdziwej sesji, żeby
rozdzielić „nadawca mniej wysłał" od „odbiorca mniej narysował"). Oba przyrządy
są dobre, tylko pytanie było złe.

**Stan: OTWARTE.** Gra chodzi w oknie bez ramki, więc łatwa przyczyna — tryb
pełnoekranowy wyłączny głodzący odtwarzanie wideo — jest wykluczona. Zostaje
zwykła konkurencja o kartę graficzną, a tego nie da się zmierzyć lokalnie: Twój
przypadek to ZDALNY nadawca, prawdziwa sieć i 1080p60, a lokalnie są dwie
instancje na jednej karcie. Wraca po B, z pomiarem z prawdziwej sesji.

**Rzecz niewyjaśniona, do sprawdzenia przy okazji:** w sesji pomiarowej nadawca
kodował 0–1 klatkę na sekundę, przechwytując monitor, na którym szła gra w oknie
bez ramki. Powinien był widzieć pełno ruchu. Podejrzenie padło najpierw na tryb
wyłączny (znane blokowanie przechwytywania), ale zgłaszający gra w oknie bez
ramki, więc to nie to. Przyczyna nieznana. Jeśli to się potwierdzi jako
powtarzalne, jest to osobna usterka i prawdopodobnie część zgłoszenia 3.

**Miara, która odpowiada słowu „laguje":** `droppedVideoFrames` z
`getVideoPlaybackQuality()` — w sesji pomiarowej 61 porzuconych klatek na ~240
wystawionych. Musi trafić do panelu z B.

### B — panel diagnostyczny i wskaźniki zużycia (0.3.3, ZROBIONE)

Zapis szeregu czasowego co sekundę, panel-podgląd z suwakiem czasu, pasek
zużycia w rogu i odcisk palca lobby. Spec:
`docs/superpowers/specs/2026-10-13-panel-diagnostyczny-design.md`.

**Rzecz, która rządziła całym projektem:** objaw zdarza się wtedy, gdy nikt
nie patrzy na aplikację. Dlatego zapis jest źródłem prawdy, a panel tylko
jego podglądem — panel pokazujący wyłącznie teraźniejszość odpowiadałby na
„czy laguje teraz", a pytanie brzmi „dlaczego lagało".

**Rejestrator mieszka w procesie głównym, nie w rendererze**, bo renderer
jest podejrzanym: dziennik prowadzony przez podejrzanego przestaje być
dziennikiem dokładnie wtedy, gdy staje się potrzebny. Stąd też pole
`streamsAgeMs` w każdej próbce: gdyby go nie było, zagłodzony renderer
wyglądałby w zapisie jak działający, bo rejestrator powtarzałby jego stare
liczby — i czytający wskazałby złe ogniwo łańcucha.

**Odcisk palca lobby jest jedyną częścią POZA flagą.** Zgłoszenie 1 wymaga
porównania dwóch wartości z dwóch maszyn; odcisk widoczny u jednej osoby nie
rozstrzygnąłby niczego. Podpowiedź (atrybut `title`) pokazuje numer kanału
i identyfikator serwera, z których skrót wyliczono. Pierwotnie zakładano, że
różnić się będzie adres serwera (domena kontra IP), ale to **hipoteza
odrzucona czytaniem wtyczki** (zob. spec): wtyczka nie przekazuje adresu,
tylko `VIRTUALSERVER_UNIQUE_IDENTIFIER`, **identyczny u wszystkich na tym
samym serwerze**, więc taki scenariusz nie może zajść. Jedyne wejście, które
realnie różni się między osobami z jednego serwera, to **numer kanału** — i
to kanału, **na którym kliknięto menu**, a niekoniecznie tego, w którym ktoś
siedzi. Dlatego podpowiedź podaje kanał jako pierwszy, a serwer z dopiskiem,
że u wszystkich jest taki sam. To jedyna wartość, o której warto rozmawiać
przez telefon, gdy odciski się różnią: jeśli dwie osoby „z tego samego
kanału" mają różne numery, przyczyna jest znaleziona.

**Pułapka znaleziona przy okazji:** `readFlags` w `cli.ts` po cichu gubił
flagi bez wartości — samo `--diagnostics` nigdy nie trafiało do mapy. Dla
flag Electrona (`--inspect`) nie miało to znaczenia, bo nikt ich nie czyta,
ale własna flaga logiczna milcząco nie działała. Obsługa flag bez wartości
doszła więc świadomie (pusty łańcuch jako znacznik obecności), z testami na
oba położenia flagi w wierszu poleceń: jako ostatni argument i przed inną
flagą. Cena: liczy się sama obecność, wartość jest ignorowana, więc
`--diagnostics=false` też włączało diagnostykę. Ta poprawka
wywołała też regresję, wyłapaną w przeglądzie: puste `--signaling` wpadało do mapy
jako pusty łańcuch, a `??` nie cofa się do wartości domyślnej przy pustym
napisie (stąd `||`).

> **Dopisek z 0.3.4:** samej flagi `--diagnostics` **już nie ma** — zastąpiło
> ją pole wyboru zapisywane w `settings.json`, a pole `LaunchOptions.diagnostics`
> zostało usunięte, więc odesłanie do jego dokumentacji prowadziłoby w nic.
> Opisana wyżej obsługa flag **bez wartości** została w `readFlags` celowo,
> choć nie ma dziś ani jednego czytelnika: zmierzone przy 0.3.4, że wycięcie
> tych dwóch linii zostawia wszystkie testy `cli.ts` na zielono. Trzyma ją
> tam nie pokrycie, a to, że następna własna flaga logiczna weszłaby przez
> `flags.has` i bez niej przestałaby działać **po cichu** — dokładnie ten błąd,
> który naprawia ten akapit.

**Odczyt GPU z wstrzykiwanym uruchamiaczem** (`readGpu`), żeby dała się
przetestować ścieżka, która w praktyce zdarza się najczęściej: brak
`nvidia-smi`. Brak odczytu to zawsze `null`, nigdy zero — zero znaczyłoby
„karta nic nie robi".

**Zasada, która wyszła trzy razy:** czas trwania mierzy się zegarem
monotonicznym (`performance.now()`), znacznik czasu zegarem ściennym
(`Date.now()`), a mianownik tempa musi pochodzić z tego samego źródła co
licznik. Wyłapane w przeglądach przed zamknięciem wydania: (1) wiek danych
liczony `Date.now()` dałby wynik ujemny po cofnięciu zegara i zawyżony po
skoku w przód, czyli fałszywe „renderer milczy"; (2) odstęp liczony z tyknięć
rejestratora, gdy liczniki klatek pochodzą z renderera, dawał 927 klatek na
sekundę po powrocie z 30-sekundowej ciszy (zamiast 30) oraz „0,0 kl./s"
oznaczone jako świeże, gdy ten sam push widziano w dwóch kolejnych
tyknięciach; (3) poprawka z (2) zmieszała zegar ścienny (`at`) z
monotonicznym (`streamsAgeMs`), a drżenie rzędu ±3 ms przywracało fałszywe
zero w około 30% przypadków — stąd próg `STREAMS_MIN_INTERVAL_MS`.

**Sprawdzone na żywo (2026-10-15, przed scaleniem).** `npm run e2e:diagnostyka`
przeszedł w całości na prawdziwych trzech oknach. Liczby z przebiegu, bo są
pierwszymi prawdziwymi danymi tego wydania i warto mieć je na piśmie:

- **tempo próbek: mediana 1005 ms** (min 1003, max 1009, z jedenastu odstępów)
  — zegar rejestratora trzyma 1 Hz z dokładnością kilku milisekund;
- **`framesPresented` 13 → 362 w ośmiu próbkach** (~44 kl./s przy 1920x1080),
  niezerowe i rosnące w **ośmiu z ośmiu** próbek z czasu strumienia. To było
  najważniejsze pytanie całego wydania: klatki WYSTAWIONE widzowi nie ma ich
  w `getStats()`, więc gdyby to pole zostawało `null`, cała diagnostyka
  zacinania byłaby bezwartościowa;
- **najgorszy `streamsAgeMs`: 376 ms** przy progu przestarzałości 3000 ms —
  renderer nadążał z zapasem, więc żadna próbka nie udawała danych, których nie ma;
- **nazwa pliku per sesja działa**: `2026-10-15-124558.jsonl`, dwanaście linii,
  zero notek o sufcie, `instanceId` w każdej próbce (sprawdzian asertuje to
  w każdej linii);
- **bramkowanie flagą potwierdzone na żywo**: pasek z flagą pokazał
  `CPU 1% · RAM 633 MB · GPU 40% · VRAM 5,7/12,0 GB`, a bez flagi `null`;
- **odcisk palca rozstrzyga**: dwie instancje w jednym kanale dały
  `lobby 325b0f8f`, trzecia w innym `lobby 0483ca0e`. `\n` w atrybucie `title`
  faktycznie łamie linie — dymek wyszedł trzywierszowy, z kanałem na pierwszym
  miejscu.

**Rzecz zauważona przy okazji, ważna dla kawałka A:** okno widza miało
`visibility: visible`, ale `focus: false` — i mimo braku skupienia wystawiło
399 klatek, porzucając 7 (1,8%). To NIE jest dowód, że w produkcji jest tak
samo: ten harness świadomie włącza trzy flagi przeciw dławieniu, których
produkcyjne okno nie ma. Ale pokazuje, że **samo odebranie skupienia nie
zabiera klatek**, gdy dławienie jest wyłączone — czyli pytanie dla kawałka A
brzmi „czy te flagi są potrzebne", a nie „czy brak skupienia szkodzi".

**Czego ten przebieg NIE sprawdził** (zostaje do obejrzenia okiem): odstępu na
dole listy uczestników pod paskiem zużycia, czy jedenaście kolumn tabeli mieści
się w wąskim oknie, i czy panel nadąża z prawdziwym zegarem — sprawdzian nie
otwiera panelu, bo czyta zapis i DOM, a nie interfejs.

**Sonda o karcie graficznej (2026-10-15), wynik NEGATYWNY dla drogi
niezależnej od producenta.** Przy planie „pasek zużycia dla każdego"
`nvidia-smi` jest ślepą uliczką dla AMD i Intela. Zmierzone:

- **liczniki wydajności Windows** (`\GPU Engine(*)\Utilization Percentage`,
  to z nich czyta Menedżer zadań): **~3,9 s na jeden odczyt**, 901 instancji
  liczników. To **84 razy** drożej niż `nvidia-smi` (46,5 ms). Do próbkowania
  co sekundę nie nadaje się w żadnym wariancie;
- **`Win32_VideoController.AdapterRAM` KŁAMIE**: dla RTX 4070 podaje 4095 MB
  zamiast 12 GB (przepełnienie 32-bitowego pola). Nie używać do rozmiaru VRAM;
- **rejestr** (`HardwareInformation.qwMemorySize` w kluczu klasy kart
  graficznych): nazwa karty i rozmiar pamięci **poprawnie i tanio** — RTX 4070
  → 12282 MB, zgodnie z `nvidia-smi`; koszt **6 ms**, raz przy starcie,
  niezależnie od producenta.

Stąd kształt: nazwa i VRAM z rejestru u każdego przy starcie; bieżące zużycie
tylko tam, gdzie jest NVIDIA; **bez NVIDII nie odpytujemy wcale**. To ostatnie
odwraca rozstrzygnięcie z 0.3.3, które świadomie NIE wygaszało odpytywania po
awarii — uzasadnieniem było, że flaga jest narzędziem właściciela, a ten ma
NVIDIĘ. Gdy pasek idzie do wszystkich, uzasadnienie upada: osoba z AMD
uruchamiałaby skazany na porażkę proces co 5 sekund bez końca.

Uwaga przy okazji: maszyna właściciela ma **trzy** kontrolery wideo (Meta
Virtual Monitor, zintegrowana AMD, RTX 4070), więc „jaką kto ma kartę" nie ma
jednej odpowiedzi i interfejs musi to znośnie pokazać.

**Następny krok:** wrócić do kawałka A z zapisem z prawdziwej sesji ze
zdalnym nadawcą i odpowiedzieć, które ogniwo łańcucha siada.

**Dla kawałka C — to, co wyszło przy okazji i czego nikt nie szukał** (to
najcenniejszy wynik tego wydania):

- ~~Kanał kliknięty, nie zajmowany, jako kandydat na przyczynę zgłoszenia 1.~~
  **ZROBIONE (wtyczka 0.2.0)**: potwierdziło się, pokój liczy się teraz z kanału,
  w którym się siedzi.
- ~~Brak `requestSingleInstanceLock()`.~~ **ZROBIONE (2026-12-30)**: kliknięcie
  w menu podnosi otwarte okno, a z innego kanału przenosi je do nowego lobby.
  Wcześniej ta sama osoba siedziała w lobby podwójnie. Kilka okien naraz (testy)
  dalej daje osobny `--user-data-dir`.
- **Okno zna tylko ID kanału**, którego klient TS3 nie pokazuje w zwykłym
  widoku — rozmówcy porównają „42 kontra 57", ale nie sprawdzą tego z niczym,
  co widzą w TS3. `--channel-name` przekazywane przez wtyczkę zrobiłoby
  podpowiedź realnie użyteczną (zmiana w C++ i w `cli.ts`).
- **Mylące nazwy.** `LaunchOptions.ts3ServerAddress` i parametr
  `deriveRoomId(ts3ServerAddress)` w produkcji dostają identyfikator serwera,
  nie adres (komentarz w `room.ts` też mówi o „adresie serwera TS3").
  Przemianowanie dotyka pięciu plików (`cli.ts`, `cli.test.ts`, `room.ts`,
  `room.test.ts`, `LobbyView.tsx`) i czeka na kawałek C.

## 6. Połączenie z serwerem wraca samo — ZROBIONE (2026-12-30)

Zaczęło się od zrzutu kolegi z 0.3.4: „Nie udało się połączyć z
wss://ts3-screenshare-signaling.onrender.com". Odtworzone słowo w słowo na żywym
serwerze; pomiary Rendera są w `signaling-server/README.md`.

- **Przyczyna:** po ~15 minutach ciszy Render zrywa połączenia i usypia serwer,
  także gdy ktoś siedzi w lobby. 0.3.4 próbowało połączyć się dokładnie raz,
  a próba pół minuty po zaśnięciu dostała odmowę.
- **Druga przyczyna zgłoszenia 1** (wniosek z pomiarów, nie obserwacja u dwóch
  osób): po takim zerwaniu obraz leciał dalej, bo idzie bezpośrednio między
  ludźmi. Kto wtedy wyszedł i wrócił, trafiał do pustego pokoju na świeżo
  uruchomionym serwerze, a reszta go nie widziała aż do otwarcia okna od nowa.
- **Teraz:** aplikacja ponawia sama (`keepConnected.ts`), a puls co 20 s nie
  pozwala serwerowi zasnąć i wykrywa martwe połączenie. Na żywym serwerze: powrót
  do pokoju 19 s po zerwaniu, a z pulsem połączenie otwarte po 16,5 min.

Zostaje świadomie:

- przy powrocie obraz mruga na 1–3 s, kafelek traci powiększenie, a schowany
  podgląd siebie wraca; po restarcie serwera wracają też schowane cudze obrazy;
- ubity proces aplikacji (nie zamknięte okno) widać w lobby jeszcze przez ~20 s,
  a po cichym zerwaniu łącza do 150 s;
- aplikacje do 0.3.4 włącznie nie pulsują, więc lobby złożone z samych takich
  dalej zasypia.

## 4. Drobne

- **Nazwa użytkownika Windows spoza strony kodowej systemu** (np. cyrylica na
  polskim Windows): instalator zapisuje ścieżkę aplikacji stroną kodową, więc
  wtyczka jej nie znajdzie. Polskie litery działają od wtyczki 0.2.0.
- **Podpis kodu** — SmartScreen ostrzega przy instalacji. Certyfikat to kilkaset
  złotych rocznie.
- **Dźwięk nie działa na Sound Blaster AE-5** (`NotReadableError`), a u innych
  osób tak. Karty Creative nie wspierają pętli zwrotnej WASAPI.

### Długi z przeglądów kodu (kamera, 2026-08-07)

Znalezione przy przeglądach, świadomie odłożone jako drobne. Każdy na
kilkanaście minut:

- **Sekcja „Kamera" w trybie samodzielnym nic nie robi.** `App.tsx` woła
  `useCamera(false, …)`, a tryb bez wtyczki i tak nic nie nadaje — ustawienia
  lądują w stanie i giną przy zamknięciu okna.
- ~~Błąd nieudanego zatrzymania ekranu nie ma gdzie się pokazać.~~
  **ZROBIONE (2026-12-30)**: `startError` ma pasek także w głównym widoku.
- **`takeOldestPending` w `SignalingClient` może odrzucić niewłaściwą
  obietnicę**, bo wiadomość `error` z serwera nie niesie pola `kind`.
  **Od 2026-12-30** odbity sygnał do osoby, która wyszła (`Nieznany peer`),
  nie wywraca już niczyjego żądania, a to był jedyny przypadek spotykany
  w praktyce. Pełna naprawa dalej wymaga `kind` w protokole.
- **Test `lobby-kafelki.test.ts` buduje oczekiwanie tą samą funkcją, której
  używa implementacja** — w izolacji sprawdza sam siebie. Rozróżnialność ratuje
  osobny `session-keys.test.ts`, więc luki w pokryciu nie ma.
- **Pomiar obciążenia: wariant 1080p60 mierzył głównie rozbieg.** Okno pomiaru
  (20–40 s) pokrywało się z dochodzeniem kamery do pełnej rozdzielczości
  (~41 s), więc „+53% CPU" nie jest liczbą stanu ustabilizowanego. Do tego każdy
  wariant zmierzono jednorazowo — nie ma przedziału ufności.
- **Uwaga dla każdego, kto wróci do mierzenia wydajności:** przy dłuższych
  pomiarach Chromium dławi renderer zasłoniętego okna i FPS spada do 5–33, co
  wygląda jak limit kodera, a nim nie jest. Trzeba dodać flagi
  `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`
  i `--disable-background-timer-throttling`.

### Długi z przeglądów kodu (diagnostyka połączenia, 2026-08-10)

- **Błąd `setParameters` z `applyEncoding` widać tylko w dzienniku lobby.**
  To jedyny nadawca `onError` w `session.ts`; w oknie nie ma dla niego miejsca.
- ~~Zerwanie socketu sygnalizacji w trakcie sesji nie zapala niczego.~~
  ~~`join` nie ma limitu czasu, choć `connect` już ma.~~
  **ZROBIONE (2026-12-30)**, oba w § 6: połączenie wraca samo, a `join` bez
  odpowiedzi kończy puls.
