import { expect, test } from 'vitest'
import { cardCodecFirst, formatCodec, withStartBitrate } from '@shared/codec'

/** Wpisy z `RTCRtpSender.getCapabilities('video')` Electrona 45 na RTX 4070, w tej samej kolejności. */
const VP8 = { clockRate: 90000, mimeType: 'video/VP8' }
const RTX = { clockRate: 90000, mimeType: 'video/rtx' }
const BASELINE = {
  clockRate: 90000,
  mimeType: 'video/H264',
  sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42001f'
}
const HIGH = {
  clockRate: 90000,
  mimeType: 'video/H264',
  sdpFmtpLine: 'level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032'
}
const H265 = {
  clockRate: 90000,
  mimeType: 'video/H265',
  sdpFmtpLine: 'level-id=123;profile-id=1;tier-flag=0;tx-mode=SRST'
}

test('H.264 High idzie na początek, reszta zostaje w swojej kolejności', () => {
  expect(cardCodecFirst([VP8, RTX, BASELINE, HIGH, H265])).toEqual([
    HIGH,
    VP8,
    RTX,
    BASELINE,
    H265
  ])
})

test('bez H.264 High kolejność się nie zmienia', () => {
  // Zwykłe H.264 potrafi kodować procesor, więc ono nie może wyprzedzić VP8.
  expect(cardCodecFirst([VP8, RTX, BASELINE, H265])).toEqual([VP8, RTX, BASELINE, H265])
})

test('start 2 Mb/s dostaje H.264, a reszta odpowiedzi i końce linii zostają', () => {
  const before = [
    'a=rtpmap:118 H264/90000',
    'a=fmtp:118 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f',
    'a=rtpmap:119 rtx/90000',
    'a=fmtp:119 apt=118',
    'a=rtpmap:96 VP8/90000',
    'a=fmtp:49 level-id=123;profile-id=1;tier-flag=0;tx-mode=SRST',
    'a=fmtp:111 minptime=10;useinbandfec=1',
    ''
  ].join('\r\n')
  const after = [
    'a=rtpmap:118 H264/90000',
    'a=fmtp:118 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=64001f;x-google-start-bitrate=2000',
    'a=rtpmap:119 rtx/90000',
    'a=fmtp:119 apt=118',
    'a=rtpmap:96 VP8/90000',
    'a=fmtp:49 level-id=123;profile-id=1;tier-flag=0;tx-mode=SRST',
    'a=fmtp:111 minptime=10;useinbandfec=1',
    ''
  ].join('\r\n')
  expect(withStartBitrate(before)).toBe(after)
})

test('odpowiedź bez H.264 zostaje nietknięta', () => {
  const sdp = 'a=rtpmap:96 VP8/90000\r\na=rtpmap:98 VP9/90000\r\na=fmtp:98 profile-id=0\r\n'
  expect(withStartBitrate(sdp)).toBe(sdp)
})

test.each([
  // Nazwy odczytane z `getStats()` w Electronie 45, obie strony połączenia.
  ['H264', 'MediaFoundationVideoEncodeAccelerator (NVIDIA H.264 Encoder MFT)', 'H264 · karta'],
  ['H264', 'ExternalDecoder (D3D11VideoDecoder)', 'H264 · karta'],
  ['VP8', 'libvpx', 'VP8 · procesor'],
  ['H264', 'OpenH264', 'H264 · procesor'],
  // Karta odpadła w trakcie: jej nazwa zostaje w nawiasie, ale liczy już procesor.
  ['H264', 'FFmpeg (fallback from: ExternalDecoder (D3D11VideoDecoder))', 'H264 · procesor'],
  // Kto sam nic nie przechwytuje, temu przeglądarka nazwy nie podaje.
  ['H264', null, 'H264'],
  [null, null, '—']
])('kolumna „koder”: %s, %s → %s', (codec, engine, expected) => {
  expect(formatCodec(codec, engine)).toBe(expected)
})
