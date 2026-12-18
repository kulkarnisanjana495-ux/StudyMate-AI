const WINDOWS_1252_BYTES = new Map<number, number>([
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84], [0x2026, 0x85],
  [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88], [0x2030, 0x89], [0x0160, 0x8a],
  [0x2039, 0x8b], [0x0152, 0x8c], [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92],
  [0x201c, 0x93], [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b], [0x0153, 0x9c],
  [0x017e, 0x9e], [0x0178, 0x9f],
]);

const WINDOWS_1252_SPECIALS = '\\u0152\\u0153\\u0160\\u0161\\u0178\\u017d\\u017e\\u0192\\u02c6\\u02dc\\u2022\\u2020\\u2021\\u2026\\u2030\\u2039\\u203a';
const SUSPECT_ENCODING = new RegExp(
  `(?:\\u00c2[\\u0080-\\u00ff${WINDOWS_1252_SPECIALS}\\u20ac\\u201a\\u2013\\u2014\\u2018\\u2019\\u201c\\u201d\\u2122]|\\u00c3[\\u0080-\\u00ff${WINDOWS_1252_SPECIALS}\\u20ac\\u201a\\u2013\\u2014\\u2018\\u2019\\u201c\\u201d\\u2122]|\\u00e2[\\u0080-\\u00ff${WINDOWS_1252_SPECIALS}\\u20ac\\u201a\\u2013\\u2014\\u2018\\u2019\\u201c\\u201d\\u2122]{2}|\\u00f0[\\u0080-\\u00ff${WINDOWS_1252_SPECIALS}\\u20ac\\u201a\\u2013\\u2014\\u2018\\u2019\\u201c\\u201d\\u2122]{1,3})`,
  'gu',
);

function decodeWindows1252Mojibake(sequence: string): string {
  const bytes: number[] = [];
  for (const character of sequence) {
    const point = character.codePointAt(0)!;
    const byte = point <= 0xff ? point : WINDOWS_1252_BYTES.get(point);
    if (byte === undefined) return sequence;
    bytes.push(byte);
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return sequence;
  }
}

/** Repairs common UTF-8-as-Windows-1252 text corruption without changing valid Unicode. */
export function repairQuizMockMojibake(value: string): string {
  return value.replace(SUSPECT_ENCODING, (sequence) => decodeWindows1252Mojibake(sequence));
}
