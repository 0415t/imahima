const malformedUnicode = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;

export function normalizeGroupName(value: string) {
  const name = value.trim();
  if (!name || name.includes('\0') || malformedUnicode.test(name) || Array.from(name).length > 30) {
    throw new Error('グループ名は1〜30文字で入力してください。');
  }
  return name;
}

export function normalizeInviteCode(value: string) {
  const code = value.trim();
  if (!/^[A-Za-z0-9]{6,64}$/.test(code)) throw new Error('招待コードを確認してください。');
  return code;
}
