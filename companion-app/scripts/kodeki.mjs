// Czy ta maszyna ma SPRZETOWY koder wideo i ile kosztuje kodowanie programowe.
//
// Po co zostalo: czesc 2 wydania 0.3.4 byla kierowana do ludzi BEZ karty NVIDIA,
// a odpowiedz na to pytanie zalezy od maszyny. Uruchom to u kogos innego, zanim
// zalozysz cokolwiek o jego sprzecie.
//
// Nie uzywa RTCPeerConnection celowo: w petli zwrotnej szacowanie pasma
// zaglodzilo VP8 i VP9 (8-9 klatek na 8 sekund) i czasy byly nieporownywalne.
// WebCodecs nie ma szacowania pasma ani negocjacji.
//
// Material to SZUM, nie prostokaty na gladkim tle: te drugie kompresuja sie
// trywialnie i zanizyly czas klatki o polowe w pierwszym podejsciu. Ekran gry
// jest blizszy szumowi.
//
// Poprawne wartosci pola hardwareAcceleration to: no-preference,
// prefer-hardware i prefer-software. Wartosc require-hardware NIE
// ISTNIEJE i cicho wywala cala
// probe — na tym stracilem runde.
//
// ZASTRZEZENIE: WebCodecs i WebRTC maja OSOBNE fabryki koderow. Ta sonda mowi,
// czy sprzet jest widoczny dla WebCodecs, a nie czy sciezka WebRTC go uzywa.
//
// Uruchomienie otwiera JEDNO okno i nie przechwytuje pulpitu ani kamery.

import { launchApp, attach } from '../e2e/cdp.mjs'

const PORT = 9473
const KLATEK = 300

const sonda = `
  (async () => {
    if (typeof VideoEncoder === 'undefined') return JSON.stringify({ stan: 'brak WebCodecs' })

    const KODEKI = {
      'AV1':  'av01.0.08M.08',
      'VP9':  'vp09.00.10.08',
      'VP8':  'vp8',
      'H264': 'avc1.42001f'
    };
    const TRYBY = ['prefer-hardware', 'prefer-software'];
    const wyniki = [];

    // Zrodlo klatek: ImageBitmap z canvasa, przerysowywany co klatke, zeby
    // koder mial prawdziwa robote, a nie te same piksele.
    const canvas = Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 });
    const ctx = canvas.getContext('2d');
    // Szum, nie prostokaty: gladkie tlo kompresuje sie trywialnie i zanizalo
    // czas klatki w poprzedniej rundzie. Ekran gry jest blizszy szumowi.
    const szum = ctx.createImageData(1920, 1080);
    const rysuj = (n) => {
      const d = szum.data;
      let x = n * 2654435761 >>> 0;
      for (let i = 0; i < d.length; i += 4) {
        x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0;
        d[i] = x & 255; d[i + 1] = (x >>> 8) & 255; d[i + 2] = (x >>> 16) & 255; d[i + 3] = 255;
      }
      ctx.putImageData(szum, 0, 0);
    };

    for (const [nazwa, codec] of Object.entries(KODEKI)) {
      for (const tryb of TRYBY) {
        const config = {
          codec, width: 1920, height: 1080, framerate: 60,
          bitrate: 12_000_000, hardwareAcceleration: tryb,
          latencyMode: 'realtime'
        };

        let wsparcie = null;
        try {
          const r = await VideoEncoder.isConfigSupported(config);
          wsparcie = r.supported === true;
        } catch (e) {
          wyniki.push({ nazwa, tryb, wspierany: false, blad: String(e && e.message || e) });
          continue;
        }
        if (!wsparcie) { wyniki.push({ nazwa, tryb, wspierany: false }); continue; }

        // Faktyczne kodowanie — isConfigSupported bywa optymistyczne.
        try {
          let zakodowanych = 0;
          const enc = new VideoEncoder({
            output: () => { zakodowanych++; },
            error: () => {}
          });
          enc.configure(config);

          const start = performance.now();
          for (let n = 0; n < ${KLATEK}; n++) {
            rysuj(n);
            const ramka = new VideoFrame(canvas, { timestamp: n * 16666 });
            enc.encode(ramka, { keyFrame: n === 0 });
            ramka.close();
            // Nie zalewamy kolejki: czekamy, gdy narasta.
            if (enc.encodeQueueSize > 8) await new Promise((r) => setTimeout(r, 0));
          }
          await enc.flush();
          const trwalo = performance.now() - start;
          enc.close();

          wyniki.push({
            nazwa, tryb, wspierany: true,
            klatek: zakodowanych,
            msNaKlatke: Number((trwalo / Math.max(1, zakodowanych)).toFixed(2)),
            fpsMozliwe: Math.round((zakodowanych / trwalo) * 1000)
          });
        } catch (e) {
          wyniki.push({ nazwa, tryb, wspierany: true, blad_kodowania: String(e && e.message || e) });
        }
      }
    }
    return JSON.stringify({ stan: 'ok', wyniki });
  })()
`

const app = launchApp(PORT)
app.stderr?.on('data', () => {})

try {
  const cdp = await attach(PORT)
  const w = JSON.parse(await cdp.evaluate(sonda))

  if (w.stan !== 'ok') {
    console.log('\n' + w.stan)
  } else {
    console.log('\n=== CZY ISTNIEJE SPRZETOWY KODER (WebCodecs, 1920x1080, ' + KLATEK + ' klatek) ===\n')
    console.log('kodek  tryb               wspierany  klatek  ms/klatke  mozliwe fps')
    console.log('-----  -----------------  ---------  ------  ---------  -----------')
    for (const r of w.wyniki) {
      const linia =
        r.nazwa.padEnd(7) +
        r.tryb.padEnd(19) +
        (r.wspierany ? 'tak      ' : 'NIE      ').padEnd(11) +
        String(r.klatek ?? '-').padStart(6) + '  ' +
        String(r.msNaKlatke ?? '-').padStart(9) + '  ' +
        String(r.fpsMozliwe ?? '-').padStart(11)
      console.log(linia)
      if (r.blad) console.log('         powod: ' + r.blad.slice(0, 90))
      if (r.blad_kodowania) console.log('         blad kodowania: ' + r.blad_kodowania.slice(0, 90))
    }
  }

  cdp.close()
} finally {
  app.kill()
}

console.log('\nZASTRZEZENIE: WebCodecs i WebRTC maja OSOBNE fabryki koderow.')
console.log('Ta sonda mowi, czy sprzet jest — nie, czy WebRTC z niego korzysta.')
