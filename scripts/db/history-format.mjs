import {createHash} from 'node:crypto';
import {statements} from '../../verification/issue35/sql-transactions.mjs';

export const sha256 = value => createHash('sha256').update(value).digest('hex');
// PostgreSQL to_jsonb(text[])::text: JSON strings separated by comma + space.
// This is intentionally NOT JSON.stringify(array), which omits those spaces.
export const historyHash = values => sha256('[' + values.map(value => JSON.stringify(value)).join(', ') + ']');

// Investigation only. Never use reconstructed legacy formats to accept a
// production history payload: the additive runner requires exact canonical SQL.
export function explainLegacyHistory(entry) {
  if (entry.sharedHistorySha256 === null) return null;
  const candidates = [];
  for (const [lineEndings, sql] of [['LF', entry.sql], ['CRLF', entry.sql.replaceAll('\n', '\r\n')]]) {
    for (const [storage, values] of [
      ['whole-file', [sql]],
      ['split-trim-no-terminator', statements(sql).map(part => part.sql.trim().replace(/;$/, ''))],
    ]) {
      if (historyHash(values) === entry.sharedHistorySha256) candidates.push({lineEndings, storage, values});
    }
  }
  return candidates;
}
