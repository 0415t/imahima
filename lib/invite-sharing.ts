export async function shareInviteMessage(
  message: string,
  platform: 'web' | 'native',
  share: (message: string) => Promise<unknown>,
  copy: (message: string) => Promise<void>,
): Promise<'shared' | 'copied' | 'failed' | 'cancelled'> {
  if (platform === 'web') {
    try { await share(message); return 'shared'; } catch (reason) {
      if (typeof reason === 'object' && reason !== null && 'name' in reason && reason.name === 'AbortError') return 'cancelled';
      /* Use clipboard when the browser share sheet is unavailable. */
    }
    try { await copy(message); return 'copied'; } catch { return 'failed'; }
  }
  try { await share(message); return 'shared'; } catch { return 'failed'; }
}
