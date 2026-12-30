/**
 * Stawia H.264 High na początku listy kodeków, resztę zostawia przeglądarce.
 *
 * Tylko High, bo ono jest na liście wysyłania wyłącznie przy koderze w karcie.
 * Zwykłe H.264 umie też procesor i to wolniej od VP8.
 */
export function cardCodecFirst<T extends { mimeType: string; sdpFmtpLine?: string }>(
  codecs: readonly T[]
): T[] {
  const isHigh = (codec: T): boolean => /profile-level-id=6400/.test(codec.sdpFmtpLine ?? '')
  return [...codecs.filter(isHigh), ...codecs.filter((codec) => !isHigh(codec))]
}

/**
 * Każe H.264 zacząć od 2 Mb/s. Domyślnie Chromium startuje od 0,3 Mb/s i co
 * szósta transmisja na długo zostawała przy rozmytym obrazie w 1 Mb/s.
 */
export function withStartBitrate(sdp: string): string {
  return sdp.replace(/^a=fmtp:.*profile-level-id=.*$/gm, '$&;x-google-start-bitrate=2000')
}

/**
 * Kodek i to, czy pracuje karta, czy procesor. Nazwę wykonawcy przeglądarka
 * podaje tylko temu, kto sam coś przechwytuje; innym zostaje sam kodek.
 */
export function formatCodec(codec: string | null, engine: string | null): string {
  if (codec === null) return '—'
  if (engine === null) return codec
  return `${codec} · ${/^(MediaFoundation|ExternalDecoder)/.test(engine) ? 'karta' : 'procesor'}`
}
