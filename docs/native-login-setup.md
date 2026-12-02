# 本番専用LOGINの追加

対象project refは `ogfsjaisbhyeogsubtdr`、DB識別子は `7709921036448056681`。
既存開発ref `wkghgmjennvlcrnuthtd` は拒否する。Hostedへの実行は別途承認されたときだけ行う。
この実装・隔離テストの完了は、本番LOGIN作成やRailway変更を意味しない。

## 保持するもの

- 元41本、台帳、`supabase_migrations.schema_migrations` を変更しない。
- `imahima_provisioning.state` をUPDATEしない。
- RLS/既存GRANT/RPC/トリガー/Realtime/cronを変更しない。
- 専用LOGINへのCONNECT不足時だけ、そのLOGINへDB CONNECTを明示付与する。
- 通知ワーカー3種はfalseのまま。専用LOGINの追加はPush公開の許可ではない。

初回構築ランナーは、追加後のLOGINを未想定の変化として拒否する。それが正常。
以後のこの追加作業の監査には `native-logins.mjs audit` を使う。
元チェックポイントの手修正、fingerprint再書き込み、既存migrationの再実行はしない。

## コマンドとローカルファイル

実行場所はリポジトリ直下。Node 24と既存の依存関係を使用する。
`--import tsx` は実サーバーのPool実装をそのまま利用するため必要。

```powershell
node --import tsx scripts/db/native-logins.mjs generate
```

このコマンドだけはDBへ接続しない。独立した32バイト乱数を3つ生成し、
`.runtime/native-login-secrets.json` に2LOGINのパスワードとChallenge secretを保存する。
値や接続URLを標準出力へ出さない。POSIXでは0600、Windowsでは現在ユーザーのみのACLで作成する。
既存ファイルは上書きしない。紛失・再生成は認証情報のローテーションなので自動で行わない。
パスワードマネージャー等にも安全に保管する。Git/chat/ログへ貼らない。

管理接続は既存 `.runtime/prod-target.json` とCAを使う。
専用環境変数は `IMAHIMA_PROVISION_DB_PASSWORD` と `IMAHIMA_PROVISION_API_KEY`。
通常の `.env` / CLIリンク / `PG*` / 開発用キーへのフォールバックはしない。
新規登録をOFF、他のDDL/GRANT/端末トラフィックも停止した状態で作業する。

```powershell
$env:IMAHIMA_PROVISION_DB_PASSWORD = [System.Net.NetworkCredential]::new(
  '', (Read-Host '新本番DBパスワード' -AsSecureString)
).Password
$env:IMAHIMA_PROVISION_API_KEY = [System.Net.NetworkCredential]::new(
  '', (Read-Host '新本番Publishable key' -AsSecureString)
).Password
```

**以下は1コマンドずつ、終了コード0とstatusを確認して実行する。**

```powershell
node --import tsx scripts/db/native-logins.mjs preflight --target .runtime/prod-target.json --project-ref ogfsjaisbhyeogsubtdr
node --import tsx scripts/db/native-logins.mjs create --target .runtime/prod-target.json --project-ref ogfsjaisbhyeogsubtdr
node --import tsx scripts/db/native-logins.mjs verify --target .runtime/prod-target.json --project-ref ogfsjaisbhyeogsubtdr
node --import tsx scripts/db/native-logins.mjs audit --target .runtime/prod-target.json --project-ref ogfsjaisbhyeogsubtdr
```

- preflight: `ready`。初回構築の監査と元チェックポイント一致を確認する。読み取りのみ。
- create: `created` / logins=2。SQL全体の前に、基準を `.runtime/native-login-receipt.json` に排他的保存する。
- verify: `passed`。各パスワードで実サーバーのPoolを使用し、TLS/セッション/所属/権限/SET ROLEを読み取り検証する。
- audit: `passed` / existingCatalog=unchanged / bootstrapCheckpoint=unchanged / history=41。

終了後は必ず専用環境変数を削除する。パスワード/URLを含まない最終JSONだけを共有する。

```powershell
Remove-Item Env:IMAHIMA_PROVISION_DB_PASSWORD -ErrorAction SilentlyContinue
Remove-Item Env:IMAHIMA_PROVISION_API_KEY -ErrorAction SilentlyContinue
```

## 原子性・再実行・監査範囲

2LOGINと所属を1トランザクションで作る。片方失敗時は両方ロールバック。
元ランナーと同じセッションadvisory lockを使用し、同時実行を拒否する。
LOGINはLOGIN/NOINHERIT/NOSUPERUSER/NOCREATEDB/NOCREATEROLE/NOREPLICATION/NOBYPASSRLS。
所属は対応verifierへのADMIN FALSE/INHERIT FALSE/SET TRUEだけ。
PG17が作成者postgresへ付ける管理所属は、SET/INHERITなしの場合だけ許可する。
verifier自身はNOLOGINで他の親ロールを持たないことを要求する。
パスワードを平文SQLにせず、ローカルでSCRAM verifierを計算して設定する。
SCRAM verifierも秘密情報として扱い、SQL全文・raw error・通信トレースは出力しない。
Hostedの独自監査ログ設定の挙動は隔離テストだけでは保証しない。

追加後は、2LOGINの属性/所属を厳密検査した上で、その2ロールと許可された所属だけを除外して
**元チェックポイントの指紋**を再構成する。既存のアプリ/管理カタログが一致する必要がある。
さらにDB ACL、ロール設定、履歴、チェックポイント行のダイジェストを作成前のreceiptと比較する。
role以外の変更を取り込んで新しい基準に更新することはない。
既存のfingerprintが対象とするアプリ/初回構築メタデータ等が中心で、
全Supabase管理設定やデータ本文の完全同一性を保証する監査ではない。

COMMIT応答喪失時はcreateを繰り返さない。同じsecret/receiptを保持し、auditとverifyで状態を確認する。
両LOGINがなければ、原因調査後に同じ基準でcreateを再実行できる。
両方あればcreateは拒否するのでaudit/verifyを使う。
片方だけ・余計な所属・不正ACL・基準不一致は停止し、自動DROP/修復/パスワード変更を行わない。
receiptはローカル変更記録であり、第三者署名による証明ではない。アクセス制限して保管する。

## Railway用の秘密値とTLSの確定方法

検証後、値を画面に出さず、Railwayへ転記するためのローカルprivate JSONを生成する。
このコマンドはDBやRailwayへ接続しない。

```powershell
node --import tsx scripts/db/native-logins.mjs export-runtime --target .runtime/prod-target.json --project-ref ogfsjaisbhyeogsubtdr --output .runtime/native-railway-values.json
```

生成内容:

- `DEVICE_VERIFIER_DATABASE_URL`: device LOGIN + project ref付きユーザー名、Session pooler 5432。
- `DEVICE_RECOVERY_DATABASE_URL`: recovery LOGIN + project ref付きユーザー名、同じpooler。
- `DEVICE_RECOVERY_CHALLENGE_SECRET`: 32バイト/64桁hex。全インスタンスで同じ値を維持する。
- `SUPABASE_DB_CA_BASE64`: CA証明書。値そのものは公開情報だが他の秘密値と同じprivateファイルで保管する。

URLは `sslmode=verify-full`、`sslrootcert=/tmp/imahima-supabase-db-ca.crt` を使用する。
URL内パスワードはエンコード済み。WindowsでexportしてもCAパスはLinux用のまま。
CAは秘密鍵を含まない証明書だけを受け付ける。

将来のRailway変更時に、上記4変数を**サーバーの実行時変数**として安全に設定する。
`EXPO_PUBLIC_*` やビルド成果物へ埋め込まない。SUPABASE_URLも新本番の正規URLにする。
通知ワーカー3変数はfalseを維持。NODE_TLS_REJECT_UNAUTHORIZED=0は禁止する。

RailwayのLinuxコンテナでの将来のStart Command案:

```sh
node scripts/db/native-login-settings.mjs write-ca && node --import tsx scripts/db/native-logins.mjs verify-runtime && npm run server
```

write-caはCAを上記固定パスへ作り、同じ内容なら再利用、異なる既存内容なら停止する。
verify-runtimeは実際の2つの接続URLで**実サーバーと同じPool実装**を使用する。
証明書/ホスト名検証が成功したTLSSocket、実session_user、ロール属性・所属、
直接権限の拒否、対応verifierへだけSET ROLEできることを確認する。
成功時だけサーバーを起動する。TLS検証を無効にする回避策はない。
SET ROLE後のRPC実行権限は、41本の最終状態に対応する独立した署名リストと完全一致を確認する。
必須関数・実行権限の欠落、余分な実行権限は`NATIVE_VERIFIER_EXECUTE`で拒否する。
空でない`PGOPTIONS`も管理接続・verify-runtimeともに接続前に拒否する。
pg_stat_sslだけではpooler手前のTLSを確認できないため、クライアント側の検証を使う。

管理接続でのproject ref/DB識別子照合は作成・audit・verifyで実施する。
Railwayの低権限LOGINにはpg_control_system用の追加権限を与えず、
固定ref付きpoolerユーザー名/検証済みTLS/実ロールの確認を行う。
Hosted poolerの新ロール反映や、Railwayの実CA/名前解決/秘密値設定は現地確認が必要。
この実装時点ではRailway設定・起動・接続を行っていない。

## 対象限定のテスト

```powershell
node --import tsx --test tests/test-native-logins.mjs
```

既存の内部ネットワーク/tmpfsの隔離スタックと実Poolを使用する。
HostのOpenSSL（WindowsではGit同梱）で試験用CA/証明書を作り、所有確認したコンテナだけへ配置する。
localhostのtrust認証による偽陽性を避けるため、当該2LOGINに限りSCRAM認証を強制する。
正常TLS、誤CA、誤ホスト名、誤パスワード、原子性、監査・誤指定・同時実行拒否を確認する。
実Hosted Session pooler・Railwayネットワーク・ネイティブ実機/APIの書き込み動作は別工程。

## 構築済み本番での追加確認（操作者が承認後に実行）

秘密値・接続URL・証明書・receipt・初回チェックポイントは再生成しない。
既存の専用環境変数とCAを設定した専用シェルで、次の読み取り専用確認だけを行う。

```powershell
node --import tsx scripts/db/native-logins.mjs verify --target .runtime/prod-target.json --project-ref ogfsjaisbhyeogsubtdr
node --import tsx scripts/db/native-logins.mjs audit --target .runtime/prod-target.json --project-ref ogfsjaisbhyeogsubtdr
```

それぞれ成功してから次へ進む。auditでは元チェックポイント・履歴・既存カタログの一致と、
追加した書き換えルール検査を確認する。失敗時は停止し、GRANTやチェックポイントを手修正しない。
create・apply・activate-cronは再実行しない。Railwayのverify-runtimeは既存Start Commandで
次回承認されたデプロイ時に実行されるため、この確認のための再デプロイは不要。
