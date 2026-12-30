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
