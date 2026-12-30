# audio-native — dzwiek z wybranej aplikacji

Modul N-API przechwytujacy dzwiek **jednego procesu** (i jego potomkow) przez
Windows Process Loopback API. To krok 1 z punktu 2 w `../TODO.md`.

Wymaga Windows 10 2004+ i architektury x64.

## Uzycie

```js
const { AudioCapture, FORMAT } = require('ts3-screenshare-audio')

const capture = new AudioCapture(pidAplikacji)
capture.start((chunk) => {
  // chunk: Buffer z przeplatanym PCM wg FORMAT (L, R, L, R...)
})
// ...
capture.stop()
```

`FORMAT` to `{ sampleRate: 48000, channels: 2, bytesPerSample: 4, encoding: 'float32' }`.
Pochodzi z C++, zeby renderer nie zgadywal czestotliwosci przy budowaniu
`AudioBuffer`.

PID bierze sie z wybranego okna:

```js
const { pidForWindow } = require('ts3-screenshare-audio')

// desktopCapturer nadaje zrodlom id "window:<HWND>:0" — ta liczba to uchwyt.
const pid = pidForWindow(12345)   // 0 = nie ma takiego okna
```

Poza dzwiekiem jest tu jedno wywolanie Windows, ktorego Electron nie udostepnia:

```js
const { keepTimersPrecise } = require('ts3-screenshare-audio')

keepTimersPrecise()   // false = Windows odmowil
```

## Budowanie i sprawdzanie

```bash
npm install && npm run build && npm test && npm run check:electron
```

`npm test` (vitest) sprawdza logike w Node. **`npm run check:electron`
jest osobno i nie jest formalnoscia** — patrz nizej.

## Co ustalilismy pomiarem

### Przechwytywanie jest naprawde per-proces

Probe (`probe.cpp`, Windows 11 build 26200, SDK 10.0.26100.0):

| Cel | Niezerowe probki | Szczyt |
| --- | --- | --- |
| proces grajacy ton 440 Hz | 476 032 | 0,0884 |
| proces cichy (Explorer)   | **0**   | 0,0000 |

Oba pomiary w tym samym czasie, gdy ton gral. Explorer dostal czysta cisze.

### Cichy proces mimo wszystko oddaje ramki

Strumien loopback chodzi zegarem silnika audio, nie aktywnoscia aplikacji.
`powershell.exe`, ktory nic nie gra, dal 95 520 ramek w 2 s (~48 kHz).
Dzieki temu testy nie potrzebuja niczego grajacego w tle.

### Nieistniejacy PID NIE daje bledu

Windows aktywuje loopback dla PID-u 999999 bez mrugniecia i podaje cisze
w nieskonczonosc (48 000 ramek, same zera). Cicha awaria jest gorsza od
glosnej, wiec konstruktor sam sprawdza proces przez `OpenProcess` i rzuca.

Kod `ERROR_ACCESS_DENIED` traktujemy jako "proces istnieje" — oznacza tylko,
ze nalezy do kogos innego, a loopback i tak zadziala.

**To bedzie wazne przy kroku 4** (mapowanie okna na PID): zle mapowanie nie
objawi sie bledem, tylko cisza.

### Electron odrzuca zewnetrzne bufory

Pierwsza wersja oddawala probki przez `Napi::Buffer::New` ze wskaznikiem
zewnetrznym — bez kopii, wiec szybciej. **Przechodzila wszystkie testy w Node
i oddawala ZERO probek w Electronie**: klatka pamieci V8 odrzuca takie bufory
komunikatem `External buffers are not allowed`, a callback rzucal wyjatek okolo
sto razy na sekunde.

Dlatego jest `Napi::Buffer::Copy` i dlatego istnieje `check/electron.js`.
Testy w Node tej klasy bledow nie widza.

### `stop()` musi gasic tez kolejke

Warstwa natywna zatrzymuje przechwytywanie i czeka na swoj watek, ale pakiety
juz zakolejkowane w `ThreadSafeFunction` dojezdzaja **po** powrocie z `stop()`
— test lapal jeden pakiet za duzo (30 zamiast 29). Dlatego `index.js` gasi
flage przed zatrzymaniem i resztki z kolejki trafiaja w pustke.

Bez tego konsument dostawalby dzwiek po wylaczeniu udostepniania.

### Nazwane eksporty z modulu CJS sa niepewne

Main process laduje modul przez `await import()`. Node zgaduje wtedy nazwane
eksporty CommonJS statycznym lekserem — i zrobil to **niekompletnie**:
z trojki `AudioCapture` / `FORMAT` / `pidForWindow` rozpoznal dwa pierwsze,
a trzeci zostawil wylacznie w `default`. Polowa modulu dzialala, a brak
`pidForWindow` wyszedl dopiero w uruchomionej aplikacji.

Dlatego `main/audio.ts` bierze `default`, a nie nazwane eksporty.

### Zminimalizowana aplikacja ma wolniejsze zegary

Windows 11 przestaje pilnowac zegarow procesu, ktorego okno jest zminimalizowane:
5 ms trwa wtedy 15 ms. Przechwytywanie ekranu odlicza nimi klatki, wiec spadalo
z 57 do 32 kl/s. `keepTimersPrecise()` to wylacza. Wystarczy raz, w procesie
glownym aplikacji: w pozostalych jej procesach nic juz nie dodaje.

### Zamkniecie bez `stop()` wieszalo Electrona 45

Kto zamyka okno w trakcie udostepniania, ten nie wola `stop()`. Node 24.24
(Electron 45) sprzata wtedy `ThreadSafeFunction` pod blokada, na ktora czekal
konczacy sie watek nagrywania, a destruktor czekal na ten watek. Proces zostawal
w tle bez okna, razem z potomnymi ok. 350 MB, po jednym komplecie na kazde takie
zamkniecie. Zwykly Node 24.18 konczyl sie normalnie, wiec testy tego nie widzialy.

Dlatego `start()` zapisuje hak, ktory zatrzymuje watek, zanim Node ruszy
`ThreadSafeFunction`. Druga polowa poprawki to flaga
`NODE_API_SWALLOW_UNTHROWABLE_EXCEPTIONS` w `binding.gyp`: bez niej pakiet
czekajacy w kolejce przerywal zamykany proces kodem 134.

Obu rzeczy pilnuje `check/electron.js`. Z podlaczonym debugerem Electron nie
konczy sie nigdy, takze zdrowy, wiec w ten sposob tego nie sprawdzac.

### N-API nie wymaga przebudowy pod Electrona

Ten sam `.node` zbudowany dla Node 22 laduje sie w Electronie 45.8.3
(Node 24.24.0) i dziala. Zadnego `electron-rebuild`.

## Jak uzywa tego companion-app

Zalezność `file:../audio-native` z `install-links=true` — czyli prawdziwa kopia
w `node_modules`, nie symlink (electron-builder nie pakuje niczego spoza
katalogu projektu). Szczegoly i pulapka ze starzejaca sie kopia: `../TODO.md`.

Sprawdzian calej drogi do renderera, takze w wersji spakowanej:

```bash
cd ../companion-app && npm run e2e:audio
```

## Co dalej

Kroki 3-4 z `../TODO.md`: zamiana PCM na `MediaStreamTrack` (najwieksze ryzyko
— opoznienie i synchronizacja z obrazem) oraz mapowanie wybranego okna na PID.

`probe.cpp` zostaje jako dowod i najprostsze narzedzie diagnostyczne:

```bat
cl /nologo /EHsc /std:c++17 probe.cpp /Fe:probe.exe /link ole32.lib mmdevapi.lib
probe.exe <PID> [sekundy]
```
