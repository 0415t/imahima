export function isEffectivelyFree(isFree: boolean | null, freeUntil: string | null, now: number) {
  return Boolean(isFree && (freeUntil === null || Date.parse(freeUntil) > now));
}

export function formatRemaining(freeUntil: string | null, now: number) {
  if (!freeUntil) return '設定なし';
  const deadline = Date.parse(freeUntil);
  if (!Number.isFinite(deadline)) return '設定なし';
  const milliseconds = deadline - now;
  if (milliseconds <= 0) return '終了しました';
  const minutes = Math.ceil(milliseconds / 60_000);
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  if (hours && remainingMinutes) return `${hours}時間${remainingMinutes}分`;
  if (hours) return `${hours}時間`;
  return `${remainingMinutes}分`;
}
