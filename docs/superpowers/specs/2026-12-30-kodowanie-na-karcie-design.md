# Kodowanie ekranu na karcie graficznej — projekt (krótki)

## Po co

Obraz ekranu koduje dziś procesor (VP8). Na starcie i w 4K nie nadąża, a przy
kilku widzach zajmuje kilka rdzeni, które przydałyby się grze. Karta ma do tego
osobny układ, który stoi bezczynnie.

| 60 kl/s, RTX 4070, sztuczna „gra” | dziś (VP8) | na karcie (H.264) |
|---|---|---|
| 1080p, 8 Mb/s | 15–45 kl/s przez kilka sekund, potem 55–60 | ok. 60 od pierwszej sekundy |
| 1440p, 15 Mb/s | 14 kl/s przez ok. 10 s, po 20 s 56 | ok. 60 od pierwszej sekundy |
| 4K, 25 Mb/s | 8–10 kl/s, także po 25 s | ok. 60 od pierwszej sekundy |
| 1080p, 4 widzów: procesor nadającego | 6,1 rdzenia | 1,0 rdzenia |

**Dlaczego poprzednia próba nie wyszła:** Electron 33 nie umiał wysyłać H.264,
a kod połykał błąd, więc wyglądało, że działa. Nikt też nie ustalił, czemu
w spakowanej aplikacji zostawało VP8. Electron 45 H.264 wysyła, a ten projekt
pilnuje dwóch pozostałych rzeczy: żadnego cichego błędu i sprawdzenie na paczce.

## Cele

- Ekran w 1080p, 1440p i 4K idzie w 60 kl/s od początku, gdy karta to potrafi.
- W tabeli pod `Ctrl+Shift+D` widać, czym koduje się każdy strumień.

## Czego nie robimy

- Kamera zostaje na VP8: to 0,3 rdzenia na widza, a GeForce ma limit 12 koderów naraz.
- Bez AV1, H.265, nowych ustawień, własnego modułu i zmian na serwerze.
- Bez samoczynnej zmiany kodeka w trakcie transmisji (powód w „Podejściach”).

## Czego nie wolno

- Kto nie ma sprawnego kodera w karcie, nie może mieć gorzej niż w 0.3.6.
- Karta nie może zawiesić okna.
- Nic nie może się nie udać po cichu.

## Ograniczenia

- Testy chodzą w gołym Node, więc logika do sprawdzenia siedzi w `src/shared/`
  albo w `LobbySession`.
- Mamy tylko NVIDIĘ. AMD i Intela sprawdzą dopiero znajomi.

## Podejścia

| | Co daje | Co kosztuje |
|---|---|---|
| **A. H.264 na karcie przez Chromium** — wybór właściciela | 60 kl/s od startu i kilka razy mniej procesora | mała zmiana, zależy od Chromium |
| B. AV1 na karcie jako opcja | nieco lepszy obraz na słabym łączu | tylko nowe karty, w Chromium na Windows domyślnie wyłączone, i tak wymaga A jako zapasu |
| C. własny moduł przechwytywania i kodowania | pełna kontrola przy grze na 100% karty | tygodnie pracy i własne błędy na każdej karcie |

O B i C decydujemy po próbie A w prawdziwej grze.

**Karta, która milczy.** Na niektórych AMD koder przyjmuje klatki i nic nie
oddaje. Odtworzyłem to, zatrzymując sam wątek kodera:

| | Wynik |
|---|---|
| **sprawdzić kartę przed połączeniem** — mój wybór | po 3 s wiadomo, okno żyje, VP8 działa |
| wykryć ciszę w trakcie i przełączyć | gdy koder milczy od pierwszej klatki, zamknięcie połączenia wiesza okno |

## Jak to ma działać (decyzje moje)

1. **Sprawdzenie karty.** Przed ofertą ekranu karta dostaje 10 klatek 1080p do
   zakodowania. Oddała paczkę: H.264. Błąd albo 3 s ciszy: VP8. Trwa to około
   0,15 s i odbywa się przy każdym nowym połączeniu (równoczesne dzielą jedno
   sprawdzenie), więc ponowne włączenie udostępniania sprawdza kartę od nowa.
   Połączenie trafia na listę od razu, czeka tylko oferta: inaczej rezygnacja
   widza w tym czasie by przepadła.
2. **Kolejność kodeków.** H.264 High na początku, reszta bez zmian. Widz bez
   dekodera High dostaje VP8, a starsze wersje aplikacji (Electron 33) grają H.264.
3. **Błąd** przy ustawianiu kodeka pokazuje się w aplikacji, a transmisja idzie
   dalej na VP8.
4. **Start od 2 Mb/s** zamiast 0,3: bez tego co szósty start zostawał przy
   rozmytym 1 Mb/s, z tym 16 na 16 było dobrych.
5. **Wyłączony limit jakości w Chromium**
   (`--disable-features=MediaFoundationUseSWBRCForH264Desktop`). Z nim ta sama
   karta daje od 5 do 60 kl/s. Po każdym podniesieniu Electrona trzeba to zmierzyć
   od nowa.
6. **„Źródło” do 3840 px na dłuższym boku.** Więcej koder karty nie przyjmie
   i praca wraca na procesor (5120×1440: 4 kl/s). Monitory do 4K bez zmian.
7. **Kolumna „koder”** w tabeli strumieni: „H264 · karta”, „VP8 · procesor”.
   Zapis na dysk dostaje pełną nazwę kodera.
8. **Start udostępniania bez miniatur** wszystkich okien, których nikt nie ogląda.

## Znane koszty

- Szybkie przewijanie tekstu jest ostrzejsze, ale spóźnia się o 0,15–0,5 s zamiast
  0,05 s. W grze opóźnienie to 17 ms zamiast 9.
- Koder, który zamilknie w środku transmisji, zostawi widzom stojący obraz do
  ponownego włączenia udostępniania. Nikt takiego przypadku nie zgłosił.

## Jak sprawdzimy

- Testy: kolejność kodeków, start 2 Mb/s, karta sprawna i niesprawna, kamera bez
  zmian, rezygnacja widza w trakcie sprawdzania, błąd ustawiania kodeka.
- Ukryta aplikacja, osobno zbudowana i **spakowana**, z podstawionym obrazem:
  1080p i 4K w 60 kl/s na karcie oraz VP8 przy zatrzymanym koderze.
- Właściciel: prawdziwa gra, a u znajomych z AMD lub Intelem kolumna „koder”.

## Co zmieniły próby na żywo (2026-12-30)

- **Kartę sprawdza ukryta strona w osobnym procesie**, a nie okno aplikacji (punkt 1).
  Koder, który zawisł przy uruchamianiu, zatrzymywał w oknie wszystkie przechwycone
  klatki i obrazu nie dostawał nikt. Na całe sprawdzenie, z otwarciem strony, jest 3 s.
- **Powód awarii karty widać jako pasek w lobby** (punkt 3). Bez tego trafiał tylko do
  dziennika.
- **Obraz zmniejsza nadajnik, a nie przechwytywanie.** Chromium gubiło po drodze opis
  kolorów i widz dostawał przekłamane barwy (do 18/255), gdy źródło było większe niż
  wybrana rozdzielczość. Koszt: 0,05–0,15 rdzenia u nadającego.
- **Ekran z karty dostaje podpowiedź `motion`, a punkt 5 odpada.** Z `detail`
  i wyłączonym limitem karta robiła z nieruchomego tekstu klatki po 0,7 MB, więc widz
  oglądał kliknięcia i przewijanie do 2 s później. Teraz to ok. 0,1 s, a gra jest tak samo
  płynna. Znika więc pierwszy ze znanych kosztów i zależność od wewnętrznej nazwy
  w Chromium. VP8 na procesorze zostaje przy `detail`.
- **Okna 4K wymagały osobnej zmiany.** Koder nadążał, ale samo przechwytywanie oddawało
  31–47 kl/s (prawdziwa gra: 37), bo każda klatka szła przez procesor. Teraz zostaje
  w karcie i okno 4K ma 50–57 kl/s przy połowie procesora. Decyzje:
  - Awaria procesu graficznego kończy wtedy udostępnianie, a przy zwykłym przechwytywaniu
    nie. Dostają to więc tylko karty, które już kodowały, a zmiana działa od drugiego
    uruchomienia, bo funkcję Chromium włącza się tylko przed startem okna.
  - Każda klatka przechodzi przez `evenFrames`, bo nieparzysty rozmiar okna wywracał całe
    okno aplikacji. Przycięcie niczego nie kopiuje, a ta droga prostuje też kolory VP8.
  - Po restarcie sterownika karty udostępnianie kończy się komunikatem. Automatyczne
    wznowienie było gorsze: zostawiało czasem 1 kl/s aż do zamknięcia aplikacji.

## Zostaje budującemu

Nazwy plików i funkcji, podział na testy, dokładne brzmienie komunikatów.
