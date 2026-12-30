; Instalator kladzie aplikacje tam, gdzie Windows normalnie instaluje programy,
; a do katalogu pluginow TS3 wrzuca tylko DLL i maly plik ze sciezka do .exe.
;
; Wymuszanie $INSTDIR na katalog pluginow zostalo sprawdzone i NIE dziala —
; electron-builder nadpisuje je po preInit i aplikacja ladowala
; w %LOCALAPPDATA%\Programs mimo podmiany. Stad plik ze sciezka: plugin go
; czyta (resolveCompanionPath w plugin.c) i nie musi zgadywac lokalizacji.

!define TS3_PLUGINS "$APPDATA\TS3Client\plugins"
!define TS3_DLL "$APPDATA\TS3Client\plugins\ts3_screenshare.dll"
!define TS3_PATHFILE "$APPDATA\TS3Client\plugins\ts3-screenshare.path"

; Windows blokuje DLL zaladowany do procesu, wiec przy dzialajacym TeamSpeaku
; podmiana pluginu cicho by sie nie udala. Zamiast zgadywac po nazwie procesu,
; sprawdzamy to, co faktycznie blokuje: mozliwosc zapisu do pliku.
; Parametr SUFFIX daje unikalne etykiety — NSIS nie pozwala ich powtarzac.
!macro SprawdzTS3 SUFFIX
  ; $0 jest rejestrem WSPOLDZIELONYM - electron-builder sam z niego korzysta.
  ; Bez Push/Pop nadpisanie go tutaj rozstraja logike instalatora.
  Push $0
  sprawdz_${SUFFIX}:
  IfFileExists "${TS3_DLL}" 0 koniec_${SUFFIX}
    ClearErrors
    FileOpen $0 "${TS3_DLL}" a
    IfErrors zablokowany_${SUFFIX} 0
    FileClose $0
    Goto koniec_${SUFFIX}
  zablokowany_${SUFFIX}:
    ; Nie da sie zapisac do pliku wtyczki. Najczesciej trzyma go TeamSpeak,
    ; ale rownie dobrze moze to byc brak uprawnien albo antywirus - komunikat
    ; wymienia wszystkie trzy, zamiast wskazywac tylko jedna przyczyne.
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION \
      "Nie moge zapisac pliku wtyczki:$\r$\n${TS3_DLL}$\r$\n$\r$\nNajczestsza przyczyna: uruchomiony TeamSpeak 3.$\r$\nMoze to byc tez brak uprawnien albo blokada antywirusa.$\r$\n$\r$\nZamknij TeamSpeaka i kliknij Ponow." \
      IDRETRY sprawdz_${SUFFIX}
    Pop $0
    Abort
  koniec_${SUFFIX}:
  Pop $0
!macroend

!macro customInit
  ; Autoaktualizacja leci z /S i NIE MA PRAWA pokazac zadnego dialogu — nikt by
  ; go nie kliknal, a instalator wisialby w nieskonczonosc. Przy cichym
  ; przebiegu zablokowany DLL nie jest bledem, tylko normalnym stanem:
  ; TeamSpeak dziala, bo to on uruchomil aplikacje. Obsluga jest w customInstall.
  ;
  ; ETYKIETA, nie skok wzgledny: !insertmacro rozwija sie do wielu instrukcji,
  ; wiec "IfSilent +2" wladowaloby sie w srodek makra.
  IfSilent pomin_sprawdzenie_ts3 0
    !insertmacro SprawdzTS3 "init"
  pomin_sprawdzenie_ts3:
!macroend

!macro customInstall
  SetOutPath "${TS3_PLUGINS}"

  ; $0 jest rejestrem WSPOLDZIELONYM - electron-builder sam z niego korzysta.
  Push $0

  ; Zostalosc po poprzedniej cichej podmianie. Windows zwalnia ten plik dopiero
  ; po restarcie TeamSpeaka, wiec kasujemy "jak sie uda" i nie sprawdzamy wyniku.
  Delete "${TS3_DLL}.old"

  ; Zaladowanego DLL nie da sie NADPISAC, ale MOZNA go PRZEMIANOWAC — sprawdzone,
  ; patrz e2e/dll-swap.mjs. Rozgalezienie idzie po tym, co FAKTYCZNIE blokuje
  ; plik, a nie po trybie instalatora: przy zamknietym TS3 (instalacja reczna)
  ; leci zwykle nadpisanie i wtyczka dziala od razu, a przy zablokowanym pliku
  ; (autoaktualizacja) stary plik idzie na bok i TeamSpeak przelaczy sie na nowy
  ; przy nastepnym starcie.
  IfFileExists "${TS3_DLL}" 0 wpisz_dll
    ClearErrors
    FileOpen $0 "${TS3_DLL}" a
    IfErrors odsun_stary 0
      FileClose $0
      Goto wpisz_dll
    odsun_stary:
      Rename "${TS3_DLL}" "${TS3_DLL}.old"
  wpisz_dll:

  File "${BUILD_RESOURCES_DIR}\ts3_screenshare.dll"

  ; Pelna sciezka do .exe — po niej plugin znajduje aplikacje. Tego pliku nikt
  ; nie trzyma otwartego, wiec zwykly zapis wystarczy.
  FileOpen $0 "${TS3_PATHFILE}" w
  FileWrite $0 "$INSTDIR\${PRODUCT_FILENAME}.exe"
  FileClose $0

  Pop $0

  DetailPrint "Plugin TS3: ${TS3_PLUGINS}"
  DetailPrint "Aplikacja: $INSTDIR"
!macroend

!macro customUnInit
  ; Ta sama pulapka co w customInit, tylko wchodzi inna droga: przy KAZDEJ
  ; instalacji electron-builder uruchamia stary deinstalator przez
  ; ExecWait z /S (installSection.nsh -> installUtil.nsh) i czeka na niego.
  ; Bez tego zabezpieczenia MessageBox z SprawdzTS3 wyskakuje wlasnie tam
  ; i wiesza cala cicha aktualizacje, zanim dojdzie do customInstall.
  IfSilent pomin_sprawdzenie_ts3_uninit 0
    !insertmacro SprawdzTS3 "uninit"
  pomin_sprawdzenie_ts3_uninit:
!macroend

!macro customUnInstall
  ; Od electron-buildera 26 to makro idzie PRZED usunieciem plikow aplikacji,
  ; a aktualizacja, ktora trafi na zajety plik, wycofuje sie i zostawia stara
  ; wersje. Bez tego warunku zostalaby ona bez wtyczki. customInstall i tak
  ; nadpisuje oba pliki, wiec przy aktualizacji nie ma tu czego kasowac.
  ${ifNot} ${isUpdated}
    Delete "${TS3_DLL}"
    Delete "${TS3_DLL}.old"
    Delete "${TS3_PATHFILE}"
  ${endIf}
!macroend
