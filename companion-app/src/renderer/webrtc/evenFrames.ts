/** Klatka bez nieparzystego piksela na brzegu. Przycięcie niczego nie kopiuje. */
export function evenFrame(frame: VideoFrame): VideoFrame {
  const width = frame.displayWidth & ~1
  const height = frame.displayHeight & ~1
  if (width === frame.displayWidth && height === frame.displayHeight) return frame
  const even = new VideoFrame(frame, { visibleRect: { x: 0, y: 0, width, height } })
  frame.close()
  return even
}

/**
 * Obraz trzymany w karcie musi mieć parzyste wymiary. Nieparzyste Chromium 156
 * koduje procesorem, a przy zmniejszaniu potrafi na nich wywrócić całe okno
 * aplikacji (0xC0000005, np. okno 1920×1081). Parzyste klatki też idą tędy, bo VP8
 * wzięte prosto z przechwytywania ma przekłamane kolory (do 20/255).
 *
 * shortcut: klatki idą przez główny wątek okna, przenieść do workera, gdy zacznie je opóźniać.
 */
export function evenFrames(track: MediaStreamTrack): MediaStreamTrack {
  const even = new MediaStreamTrackGenerator({ kind: 'video' })
  // Podgląd czyta stąd rozmiar i kl/s, a generator zawsze podaje 30.
  even.getSettings = () => track.getSettings()
  const writer = even.writable.getWriter()
  const send = (frame: VideoFrame): Promise<void> =>
    writer.write(frame).catch(() => {
      /* ścieżkę zatrzymano w trakcie, nic do zrobienia */
    })

  let last: VideoFrame | null = null
  let lastAt = 0
  let redrawnAt = -Infinity
  const redraw = (): void => {
    if (!last) return
    redrawnAt = performance.now()
    // Kopię klatki nadajnik wyrzuca jako już wysłaną, więc rysujemy ją od nowa.
    const canvas = new OffscreenCanvas(last.displayWidth, last.displayHeight)
    canvas.getContext('2d')?.drawImage(last, 0, 0)
    void send(new VideoFrame(canvas, { timestamp: last.timestamp + (redrawnAt - lastAt) * 1000 }))
  }
  // Samo przechwytywanie powtarza klatkę nieruchomego okna, a ta ścieżka nie.
  // Bez tego widz, który wszedł po ostatniej zmianie, ma czarny kafelek.
  // Zegar ukrytego okna Chromium budzi raz na sekundę, a okres 1000 ms przesypiał co drugi raz.
  const repeat = setInterval(() => {
    if (performance.now() - lastAt >= 900) redraw()
  }, 900)

  void new MediaStreamTrackProcessor({ track }).readable.pipeTo(
    new WritableStream<VideoFrame>({
      write: (frame) => {
        last?.close()
        const current = (last = evenFrame(frame))
        lastAt = performance.now()
        // Tuż po powtórce koder jest jeszcze zajęty i gubi tę klatkę, więc idzie drugi raz.
        if (lastAt - redrawnAt < 30) setTimeout(() => last === current && redraw(), 30)
        return send(current.clone())
      },
      close: () => {
        clearInterval(repeat)
        last?.close()
        last = null
        even.stop()
      }
    })
  )
  return even
}
