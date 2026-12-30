import { describe, expect, it } from 'vitest';
import encodeQR from 'qr';
import { decodeQR } from 'qr/decode.js';
import { playedText, savesText, timeText } from '../src/family/hints';

describe('what tells whose a profile was', () => {
  const now = new Date(2026, 10, 14, 9).getTime();
  it('goes by the calendar, not by hours', () => {
    expect(playedText(new Date(2026, 10, 14, 0, 1).getTime(), now)).toBe('Played today');
    expect(playedText(new Date(2026, 10, 13, 23, 59).getTime(), now)).toBe('Played yesterday');
    expect(playedText(new Date(2026, 9, 24, 12).getTime(), now)).toBe('Played 3 weeks ago');
    expect(playedText(new Date(2026, 7, 2).getTime(), now)).toBe('Played in August 2026');
    expect(playedText(null, now)).toBe('Never played');
  });
  it('counts saves and time', () => {
    expect([savesText(0), savesText(1), savesText(14)]).toEqual(['no saves', '1 save', '14 saves']);
    expect([timeText(130 * 60_000), timeText(60 * 60_000), timeText(9_000)]).toEqual(['2 h 10 min', '1 h', '1 min']);
  });
});

it('a card printed by the server is read from a picture of it', () => {
  const card = 'bouncehouse:card:AAECAwQFBgcICQoLDA0ODw';
  const rows = encodeQR(card, 'raw', { border: 4 });
  const [scale, side] = [5, rows.length * 5];
  const data = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) if (rows[Math.floor(y / scale)]![Math.floor(x / scale)]) data.fill(0, (y * side + x) * 4, (y * side + x) * 4 + 3);
  expect(decodeQR({ width: side, height: side, data })).toBe(card);
});
