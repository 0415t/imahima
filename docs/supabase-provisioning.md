# 新規Supabase専用ランナー

対象はB案の新本番のみ。既存開発project ref `wkghgmjennvlcrnuthtd` は拒否する。
この文書・実装の作成はHostedへの接続・適用を意味しない。

## 適用範囲

`node scripts/db/provision.mjs` は台帳の全41本を依存順で新規構築する。
通常の更新・既存DBの取り込み・データ移行・本番運用開始後の監査には使わない。
台帳/元SQLは変更しない。対象はNode 24、Supabase PostgreSQL 17。
新プロジェクトが別majorの場合は自動で進まず、対応を別途検証する。

独立したモード:

- `preflight`: 対象、前提、空状態、履歴、チェックポイントを読み取り確認。
- `apply`: 未適用の接尾部分だけを直列適用。cronは非アクティブで終了。
- `audit`: 読み取り専用トランザクションで全41本/カタログ/空状態を確認。
- `activate-cron`: 完了状態を監査してからcronだけを有効化し、指紋を更新。

cron有効化後の`apply --resume`は`APPLY_CRON_ALREADY_ACTIVE_USE_AUDIT`で拒否する。
cronを停止したり再適用したりせず、`audit`（専用LOGIN作成後は専用LOGINの`audit`）を使う。
完了済み・cron停止中の`apply --resume`は引き続き再適用なしで終了する。

HTTPS証明書検証を無効にする`NODE_TLS_REJECT_UNAUTHORIZED=0`と、空でない`PGOPTIONS`は
接続前に拒否する。値を表示せず、実行専用シェルからこれらの設定を削除して実行する。
その他の既存`PG*`を接続先として使用することはない。

書き換えルールはチェックポイントと独立して検査する。対象スキーマのカスタムルールは
無効状態を含め`UNEXPECTED_REWRITE_RULE`で拒否する（履歴テーブルは形状検査でも拒否）。
ビューの標準`_RETURN`ルール以外は41本に存在しないため、既存の指紋SQL・ハッシュ形式は維持する。
既存チェックポイントの更新や作り直しは不要。

事前確認/監査でもセッション設定とセッションadvisory lockを使うが、DBデータ・永続設定は変更しない。
専用LOGIN、Railway変数、Auth/SMTP、Push設定は作成・変更しない。

## 初回に用意するもの

1. 明示的に作成を承認された新本番プロジェクト。API・開発端末をまだ接続しない。
2. Auth設定で新規登録を停止。全モードが `/auth/v1/settings` の `disable_signup=true` を確認する。
3. Dashboardでproject refを確認し、**その新プロジェクトのSQL Editor**で次の読み取りを行う。

```sql
SELECT current_user, current_database(), system_identifier::text
FROM pg_control_system();
```

`postgres` と `postgres` を確認し、DB識別子を設定ファイルへコピーする。
DB名だけではプロジェクトを識別できない。識別子取得権限がない場合は停止し、管理者に確認する。
手作業のターゲット識別用テーブル作成は不要。

4. Connectから直接接続、またはsession poolerの情報を取得する。port 5432のみ。
   poolerホストは推測せずDashboardから取得する。poolerユーザーは `postgres.<project-ref>`。
5. DBのCA証明書を取得する。TLSのホスト名検証/証明書検証を無効化しない。
6. 次のJSONをGit管理外の `.runtime/` 等に置く。**パスワード/APIキーは入れない**。

```json
{
  "projectRef": "<新本番の20文字project ref>",
  "systemIdentifier": "<SQL Editorで確認したDB識別子>",
  "database": {
    "host": "db.<新本番のproject ref>.supabase.co",
    "port": 5432,
    "user": "postgres",
    "database": "postgres",
    "caFile": "C:/private/supabase-db-ca.crt"
  }
}
```

session poolerの場合はhostとuserだけを実際のConnect情報へ変更する。
config内project refと別引数 `--project-ref` の一致を要求する。
秘密情報はパスワードマネージャー等から専用環境変数
`IMAHIMA_PROVISION_DB_PASSWORD`、`IMAHIMA_PROVISION_API_KEY` に供給する。
後者は当該プロジェクトの公開用APIキーでよい。
秘密値を引数・画面・チャットに表示しない。実行後は専用環境変数を削除する。
`.env`、Supabase CLIのリンク設定、既存 `SUPABASE_*` / `PG*` は読み込まない。

## 実行手順（Hostedへの実行は別途承認されたときだけ）

同じ専用シェルで実行する。下記のrefは実際の新本番refに置き換える。

```powershell
node scripts/db/provision.mjs preflight --target .runtime/prod-target.json --project-ref <NEW_REF>
node scripts/db/provision.mjs apply --target .runtime/prod-target.json --project-ref <NEW_REF>
node scripts/db/provision.mjs audit --target .runtime/prod-target.json --project-ref <NEW_REF>
node scripts/db/provision.mjs activate-cron --target .runtime/prod-target.json --project-ref <NEW_REF>
node scripts/db/provision.mjs audit --target .runtime/prod-target.json --project-ref <NEW_REF>
```

**各コマンドの終了コード0とstatusを確認してから次へ進む。** 一括貼り付けしない。
初回preflightは `ready` / applied=0 / pending=41、applyは `applied`、auditは `passed`。
auditに失敗した場合はcron有効化やRailway接続に進まない。
実行中は他のSQL Editor/CLI/ツールでDDL、GRANT、データ登録を行わない。

## 原子性・同時実行・再開

- 専用のセッションadvisory lockを全モードで取得。別ランナーが実行中なら即座に拒否する。
  第三者のSQLやAuth書き込みを強制停止する仕組みではないため、構築中は接続/登録を閉じる。
- 元SQLの外側トランザクションだけを既存解析器で外し、1ファイルごとに1トランザクションを所有する。
  SQL実行、9本目のcron一時停止、チェックポイント更新、履歴INSERTを同時にCOMMITする。
- 履歴はSQL全文（Git内容、LF改行）を `statements` の1要素として保存する。
  既存開発環境の分割保存された履歴ハッシュとは異なることがある。台帳は更新せず本文とソースを照合する。
- `imahima_provisioning.state` に対象ref/DB識別子/台帳ハッシュ/確定件数/カタログ指紋を保存する。
  一般アプリロールのアクセスは取り消す。スキーマ・関数・ACL・ロール・publication・cron等を指紋に含める。
  データや稼働統計、cron実行履歴は指紋に含めない。
- 既存履歴は台帳の**連続した先頭部分**、名称/SQL完全一致、チェックポイント一致が必要。
  未知・欠落・改変や定義/権限の変化は拒否する。履歴の自動補完/修復、DROP、データ削除はしない。
- 失敗時は直ちに停止。COMMIT応答喪失でも自動再試行しない。

失敗後はpreflightを再実行する。DBに確定した状態との一致が確認できた場合だけ、明示的に再開する。

```powershell
node scripts/db/provision.mjs apply --target .runtime/prod-target.json --project-ref <NEW_REF> --resume
```

新規構築に使ったランナーのチェックポイントがない既存DBは採用しない。
履歴/指紋が一致しない場合は、エラーを無視した再実行や手動履歴編集ではなく個別調査する。
登録や外部ツールが作ったデータがある場合も削除せず拒否する。

## 自動監査の範囲

全41本の履歴/ソース、チェックポイント以後の定義変更、public 12テーブルのRLS/所有者、
一般クライアントの列権限/DELETE/TRUNCATE/公開RPC実行権限、主要6トリガー、
Realtimeの唯一の対象 `room_message_events`、期限切れcron、専用LOGIN未作成、空状態を確認する。
カタログ指紋は、検証したソースをこのランナーが順次適用した状態からの変更検出であり、
全セマンティクスやHostedの管理設定の安全性を証明するものではない。

プラットフォームのデフォルト権限はこの構築では変更しない。レポートにもその限界を表示する。
将来オブジェクトへの広いデフォルトGRANTの扱いは別の変更として決定する。
Auth/SMTP/redirect、バックアップ、実ユーザーJWTの動作、Hosted Realtime配信、
cronの実際の定刻実行、Railwayからの接続は別工程の検証対象。
cron有効化後はDashboardで少なくとも1回の成功を確認してから公開判断を行う。

## 対象限定の隔離検証

```powershell
node --test tests/test-provisioning.mjs
```

既存 `createStack()` を利用し、Auth初期化後・migration未適用の専用Docker DBから実行する。
内部ネットワーク/tmpfs/既存イメージのみを使用し、Hostedには接続しない。
CLIにはloopbackやテスト用接続を許すスイッチを設けず、テストは同じエンジンへ専用セッションを渡す。
元migration/台帳は変更しない。環境は所有ラベルを確認して最後に削除する。

Hostedとの差:

- 隔離DBはPostgreSQL 17のSupabaseイメージ。Hostedのminor/拡張/管理ロール差は別途preflightで確認する。
- Dockerでは管理権限を持つfixtureが準備される。Hosted postgresの権限制約を同等と主張しない。
- ローカルTCP relayは暗号化しない。Hosted CLIは正しいrefのAPI、CA検証TLS接続、SQL Editor由来DB識別子を要求する。
- 実際のSupabase APIヘッダー、Hosted TLS/poolerルーティングはこのテストでは検証しない。
- 隔離スタックはcron schedulerを無効にする。job有効化と期限切れ関数は検証するが、定刻実行成功は保証しない。
- SMTP・実Realtime・Railway・バックアップ・実端末は今回のランナーテスト範囲外。
