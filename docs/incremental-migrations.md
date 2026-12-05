# 追加migrationランナー

初期構築用 `provision.mjs` / `provision-core.mjs`、既存migration、台帳は変更しない。
`incremental.mjs` は既存DB専用。今回のレビュー対象は
`scripts/db/plans/issue72.json` に固定した42〜44本目だけ。
この文書と実装は本番適用の許可を意味しない。

## 旧履歴ハッシュ18本の調査

2026-12-05 16:02 JST、本番識別情報・CA・ホスト名を検証した読み取り専用
トランザクションで確認。server/client encoding はともにUTF8。
現在の41本はすべて `text[]` の1次元・下限1・要素数1。
要素は台帳のGitソースとバイト単位で一致するUTF-8/LF全文で、CR・BOMはない。

旧台帳の `sharedHistorySha256` は別環境の旧保存形式の証拠であり、
現在の初期構築ランナーが保存した形式の期待値ではない。
PostgreSQLの同じ計算式で、旧23本のハッシュを全件再現できた。

```sql
encode(sha256(convert_to(to_jsonb(statements)::text,'UTF8')),'hex')
```

| 原因 | 本数 | 対象version |
| --- | ---: | --- |
| 旧形式はCRLF全文を1要素で保存、現在はLF全文を1要素 | 11 | 20261001000000, 20261105000002, 20261111000000, 20261111000001, 20261107000000, 20261110000000, 20261117000001, 20261117000000, 20261112000000, 20261113000000, 20261116000000 |
| 旧形式はCRLFをSQL文ごとに分割し前後空白・末尾セミコロンを除去、現在はLF全文を1要素 | 7 | 20261006000000, 20261017000000, 20261104000000, 20261105000000, 20261105000001, 20261106000000, 20261106000001 |
| 旧形式もLF全文1要素で一致 | 5 | 20261118000000, 20261118000001, 20261118000002, 20261118000003, 20261121000000 |

7本の旧配列要素数は上記順に3, 8, 6, 3, 3, 3, 1。
分割は既存のSQL字句解析器で文字列・dollar quote・ネストコメントを保持して行い、
単純なセミコロン分割は使わない。再現は旧保存表現を特定するもので、過去の実行ツール名を証明するものではない。

ハッシュ対象はSQL本文単独やGit blobヘッダーではなく、PostgreSQLがJSON化した
配列テキストのUTF-8バイト列。複数要素の場合 `jsonb::text` は区切りに
`, ` を使い、JavaScriptの `JSON.stringify(array)` と異なる。
`sourceSha256` はGitソース本文のバイト列、`gitBlob` はGit blobヘッダー付きSHA-1で別物。
文字コードやハッシュアルゴリズムの変更ではなく、改行と配列の保存形式の違いで全18本を説明できる。

詳細証拠はローカル `.runtime/prod-history-format-result.json` に保存。
SQL本文・資格情報は含まない。旧履歴・台帳の修復や書き換えは行っていない。
`history-format.mjs` による旧形式再現は調査専用。
ランナーは旧形式を許容するためのフォールバックとして使わず、現在の正規SQL全文との完全一致を要求する。

## モードとスコープ

- `preflight`: READ ONLYで識別情報、UTF8、全履歴、対象カタログ、残りの対象を確認。
- `apply`: 確認済みの台帳接頭部より後にある、計画内の未適用分だけを実行。
- `audit`: READ ONLYで計画完了・全履歴・対象カタログを確認。途中状態は合格にしない。

すべて `--target`、別指定の `--project-ref`、`--plan` を必須とする。
接続先JSONの書式は既存の `.runtime/prod-target.json` と同じ。
接続パスワードは `IMAHIMA_PROVISION_DB_PASSWORD` のみ。
通常の `.env`、URL、Supabaseリンク設定、PG接続先環境変数からのフォールバックは使わない。
API・Railway・Pushプロバイダーへのリクエストはない。

利用形（本番では今回未実行）：

```powershell
node scripts/db/incremental.mjs preflight --target <target.json> --project-ref <ref> --plan scripts/db/plans/issue72.json
node scripts/db/incremental.mjs apply --target <target.json> --project-ref <ref> --plan scripts/db/plans/issue72.json
node scripts/db/incremental.mjs audit --target <target.json> --project-ref <ref> --plan scripts/db/plans/issue72.json
```

TLSはCA検証・ホスト名検証を必須とし、有効期限内のCAを検査する。
開発project、別project、transaction pooler、通常と異なるDB/ユーザーを拒否。
接続後はDB system identifier、postgres実行/セッションロール、PostgreSQL 17、
DB名、非replicaを確認してから排他制御・監査・適用へ進む。
`PGOPTIONS` とTLS検証無効化は接続前に拒否する。

計画は台帳全メタデータの接頭部ハッシュ、baseline/end件数、version列、
変更対象関数本文のハッシュ・所有者・言語・SECURITY DEFINER・実行時設定・実行権限、追加オブジェクト・権限の検査を持つ。
既存41本が欠けたDBの初期化や履歴採用はしない。
未知version、欠落、順序上の穴、名前/SQL差分、非正規配列、履歴テーブルのRLS/トリガー/ルール/形状違いを拒否。
台帳ローダーは従来どおりGit blob・SHA-256・依存順・ファイル一覧も検証する。

## 原子性・排他・失敗時

初期構築/LOGINランナーと同じセッションadvisory lockを全モードで取得する。
他の同系統ランナーが保持中なら即座に停止。第三者による任意DDLの実行を防ぐ仕組みではないため、
実際の適用中は別のSQL Editor/管理ツールからスキーマ・権限を変更しない。
本番のバックアップ取得・運用停止判断などは別途手順と承認の対象。

各migrationのSQL実行・履歴INSERT・事後検査は同じ1トランザクション。
外側のBEGIN/COMMITだけを既存字句解析器で外して実行し、ファイル自体は変更しない。
各トランザクション内でDB識別情報を再検証し、履歴テーブルを
SHARE ROW EXCLUSIVEでロック、全履歴とカタログを再確認する。
履歴テーブル以外の既存初期構築チェックポイントは更新しない。
初期構築ランナーは追加適用後の運用監査には使用しない。

42本目がcommit済みで43本目が失敗した場合、42本目だけが残り、43本目のSQLと履歴はともにrollbackする。
SQL実行後の接続断・INSERT後の失敗も同様。トップレベルのABORT・ロール切替・RESET ALLなど、
トランザクション所有や実行主体を変更する制御も接続前に拒否する。COMMIT応答を失った場合は結果を推測せず、
新しい接続で `preflight` を実行する。厳密に一致する履歴接頭部を確認できた場合のみ
未適用の接尾部を適用する。自動再試行や履歴書き換えはしない。
44本すべて適用済みの `apply` は `already_applied` を返し、SQLも履歴INSERTも再実行しない。
エラー出力は固定エラーコード/SQLSTATEのみ。SQL、DBエラー本文・detail、トークン、DSNは出力しない。

## 次回の計画

新しいmigrationを台帳に追加した後、別のレビュー済み計画ファイルを作る。
baselineCountはその時点の適用済み件数、endCountは今回対象の終端とする。
新しい台帳接頭部のメタデータハッシュと、baselineFunctions/各stepの事後条件を固定する。
既存計画を書き換えて過去の適用範囲を拡大せず、別計画で隔離DBアップグレード試験を行う。
コアには41本の最低基準以外の終端/件数/個別versionを埋め込んでいない。

## 検証

`npm run test:incremental` はローカルDockerの内部ネットワーク・tmpfs上に
所有ラベル付きの新規Supabase PostgreSQL 17を作り、cron workerを無効にしたまま検証する。
本番接続設定・パスワードをコンテナへ渡さず、既存DBやコンテナは使用しない。
正常適用、履歴不正、誤接続、ロック競合、DDL後の失敗、INSERT後の失敗、
実バックエンド切断、COMMIT応答喪失、再開、二重適用防止、カタログ改変、TLSを確認する。
既存Issue72の業務SQLテストは `node --test tests/test-issue72-integration.mjs`。

## 今回のセルフレビュー・実行結果（2026-12-05）

- 旧ハッシュ23件を本番のPostgreSQL自身で再計算し、18件の相違をすべて説明できることを確認した。
- `npm run test:incremental`: 17テスト成功、失敗/skipなし。
  実バックエンド終了と中継TCPソケットの切断、実commit後の応答喪失も含む。
  既存データ入り41→44、44適用済みでの再実行、別計画による44→45も確認した。
- `npm test`: オフライン全体502テスト成功。最初はサンドボックス内で
  Windowsの `uv_os_get_passwd` がENOMEMを返したが、制限外で再実行して成功した。
- セルフレビューでABORT等の制御と関数の言語/実行時設定の検査を補強し、
  最終版の隔離DBテストで再検証した。
- `npm run lint` と `git diff --check` も成功。lintの警告なし。
- 本番では新ランナーの `preflight` だけを実行し、`ready / applied=41 / pending=3` を確認した。
  本番で `apply`、migration SQL実行、履歴INSERTは行っていない。
- 旧初期構築ランナー・台帳・既存migrationに差分がないことをGit差分で確認した。

レビュー上、実装した要件について未解決の不具合は残っていない。
監査は履歴全体と計画に列挙した対象オブジェクト/権限の確認であり、
DB全カタログの完全同値、外部worker/Push配信、バックアップ復元の保証ではない。
本番書き込み、Railway操作、Push有効化、コミット・Pushは今回実施していない。
