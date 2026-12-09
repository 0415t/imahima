// Fixed code point policy shared with signup_private.normalize_username (migration 40).
const spaces: readonly (readonly number[])[] = [
    [0x20, 0x20],
    [0xa0, 0xa0],
    [0x1680, 0x1680],
    [0x2000, 0x200a],
    [0x202f, 0x202f],
    [0x205f, 0x205f],
    [0x3000, 0x3000],
];
const blocked: readonly (readonly number[])[] = [
    [0x0, 0x1f],
    [0x7f, 0x9f],
    [0xad, 0xad],
    [0x34f, 0x34f],
    [0x61c, 0x61c],
    [0x115f, 0x1160],
    [0x17b4, 0x17b5],
    [0x180b, 0x180f],
    [0x200b, 0x200c],
    [0x200e, 0x200f],
    [0x2028, 0x202e],
    [0x2060, 0x206f],
    [0x3164, 0x3164],
    [0xd800, 0xdfff],
    [0xfe00, 0xfe0d],
    [0xfeff, 0xfeff],
    [0xffa0, 0xffa0],
    [0xfff0, 0xfffb],
    [0x1bca0, 0x1bca3],
    [0x1d173, 0x1d17a],
    [0xe0000, 0xe0fff],
    [0x600, 0x605],
    [0x6dd, 0x6dd],
    [0x70f, 0x70f],
    [0x890, 0x891],
    [0x8e2, 0x8e2],
    [0x110bd, 0x110bd],
    [0x110cd, 0x110cd],
    [0x13430, 0x13455],
];
const within = (n: number, ranges: readonly (readonly number[])[]) => ranges.some(([a, b]) => n >= a && n <= b);
// ZWJ/emoji presentation selectors are allowed only beside emoji code points.
const emojiRanges: readonly (readonly number[])[] = [
    [0x1f000, 0x1faff],
    [0x2300, 0x23ff],
    [0x2600, 0x27bf],
    [0x2b00, 0x2bff],
    [0x2194, 0x21ff],
    [0x25aa, 0x25ff],
    [0xa9, 0xa9],
    [0xae, 0xae],
    [0x203c, 0x203c],
    [0x2049, 0x2049],
    [0x2122, 0x2122],
    [0x2139, 0x2139],
    [0x3030, 0x3030],
    [0x303d, 0x303d],
    [0x3297, 0x3297],
    [0x3299, 0x3299],
];
const emoji = (n: number | undefined) => n !== undefined && within(n, emojiRanges);

export function normalizeDisplayName(value: unknown): string {
    const invalid = () => new Error('表示名は空白を除いて1〜30文字で入力し、改行・制御文字・不正な不可視文字を含めないでください。');
    if (typeof value !== 'string') throw invalid();
    const points = Array.from(value, character => character.codePointAt(0)!);
    // Reject controls BEFORE trimming: a trailing newline must never be accepted.
    if (points.some(n => within(n, blocked))) throw invalid();
    let start = 0;
    let end = points.length;
    while (start < end && within(points[start], spaces)) start += 1;
    while (end > start && within(points[end - 1], spaces)) end -= 1;
    const normalized = points.slice(start, end);
    if (normalized.length < 1 || normalized.length > 30) throw invalid();
    for (let i = 0; i < normalized.length; i++) {
        const n = normalized[i];
        const keycap = n === 0xfe0f && normalized[i + 1] === 0x20e3 &&
            within(normalized[i - 1], [[0x23, 0x23], [0x2a, 0x2a], [0x30, 0x39]]);
        if ((n === 0xfe0e || n === 0xfe0f) && !emoji(normalized[i - 1]) && !keycap) throw invalid();
        if (n === 0x200d && (!(emoji(normalized[i - 1]) ||
            ((normalized[i - 1] === 0xfe0e || normalized[i - 1] === 0xfe0f) && emoji(normalized[i - 2]))) ||
            !emoji(normalized[i + 1]))) throw invalid();
    }
    return String.fromCodePoint(...normalized);
}
