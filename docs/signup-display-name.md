# 新規登録の表示名（Issue #54）

`profiles.username` が表示名の正本。新しいカラム・Express API・編集画面は追加しない。
認証クライアントは `signUpUser(email, password, displayName)` から
`options.data.username` を送り、既存の `logoutFlow.authenticate()` を通す。
第3引数を省略した既存呼び出しも型検査できるが、実行時には通信前にエラーを返す。
`app/sign-in.tsx` は今回の対象外で、まだ名前を渡さないため新規登録できない。
名前入力欄と第3引数の接続を完了するまで、この変更を登録機能として公開しない。
**新規登録画面の完成・結合検証前に、共有DBへこのmigrationを適用してはならない。**

## フロント担当への引き継ぎ

登録画面の登録モードだけに表示名欄を追加し、次の呼び出しに接続する。

```ts
const { user, error } = await signUpUser(email.trim(), password, displayName);
if (error) {
  // 入力値を保持してエラーを表示する。登録済みと決めつけない。
  setErrorMessage(error.message);
} else if (user) {
  // メール確認必須では user は返るが session はまだない。
  setNotice('確認メールを開いて登録を完了してください。');
}
```

名前は必須、前後空白除去後1〜30コードポイント。同名は許可する。
`normalizeDisplayName(value)` を入力検証にも再利用し、`.length` やネイティブの`maxLength`だけで判定しない。
ローカル検証エラーはAuth通信前に返る。DB/ネットワーク/ログアウト競合エラーも`error`として返る。
DBの検証失敗はAuth側で汎用的な保存エラーになる場合があるため、DBエラー本文から入力項目を推測しない。
通信結果不明時の無条件な自動再登録を避け、確認メール・再ログインを案内する。
`user`だけでログイン済みと判断せず、既存の認証状態通知または`getCurrentSession()`でセッションを確認する。
メール確認必須では、プロフィールはメール確認前の登録トランザクションで保存される。

将来の名前編集は、新規APIを作らずログイン中の本人のプロフィールを更新する。

```ts
const username = normalizeDisplayName(input);
const { session, error: sessionError } = await getCurrentSession();
if (sessionError || !session || !supabase) throw sessionError ?? new Error('ログインが必要です');
const { data, error } = await supabase.from('profiles')
  .update({ username }).eq('id', session.user.id).select('id, username').single();
if (error) throw error;
// 保存結果はdata.usernameを使う。アカウント切り替え後の古い画面へ反映しない。
```

RLSで本人のみ更新でき、匿名・他人・service_roleには名前更新を許可しない。
service_roleのキーをアプリに渡さない。Authメタデータの変更だけでは表示名は更新されない。
編集画面の追加は今回の実装範囲外。

## Issue #54の分担

- バックエンド/認証クライアント：名前送信、登録・更新検証、既存ユーザー互換、権限維持、
  隔離Auth/DB試験とCI定義まで実装済み。共有DB適用・配備・GitHub Actionsの成功確認は含まない。
- フロント残作業：登録時だけの必須入力欄、コードポイント数とエラー表示、送信中制御、
  第3引数の接続、確認メール待ちとログイン完了の区別、登録後のグループ/チャット表示確認、Web/Android/iOS受入。
- 既存の登録画面は未接続のため、Issue #54全体を完了・クローズ扱いにしない。

## 入力仕様

- 文字列のみ。下記の前後空白を除去後、Unicodeコードポイント数で1〜30文字。
- 日本語・絵文字・内部の通常空白・同名を許可。Unicode正規化や大小文字変換はしない。
- 前後除去は U+0020、00A0、1680、2000〜200A、202F、205F、3000 の固定集合。
- 改行・タブを含むC0/C1制御文字、行・段落区切り、双方向制御、ゼロ幅スペース、
  BOM、soft hyphen、フィラー、タグ文字等の不可視・書式制御を拒否する。
  制御文字は前後空白除去の**前**に拒否する。末尾改行をtrimで受理しない。
- ZWJ（U+200D）は固定の絵文字範囲の間、FE0E/FE0Fはその範囲の直後に限定して許可。
  家族絵文字やハートは利用可能。数字・#・*＋FE0F＋U+20E3のキーキャップ絵文字も許可。
  Latin文字間のZWJ、単独のセレクタは拒否。
  その他の異体字セレクタ・補助面タグは拒否する。すべての文字体系の結合制御を許可する仕様ではない。
- 固定範囲は `lib/display-name.ts` とmigration内の関数に明示。
  JavaScriptの `.length`、`.trim()`、Unicodeプロパティ正規表現、DBのロケール依存分類には依存しない。
  JSは `Array.from`、UTF-8 DBは `char_length` でコードポイントを数える。
  30コードポイントは30個の見た目の文字と一致しない場合がある。

## DBと権限

40本目は `20261211000000_signup_display_name.sql`。台帳の依存順で適用する。
`handle_new_user()` はJSONの型と名前を検証してプロフィールを作成する。
Authユーザー作成と同一トランザクションなので、検証・プロフィール保存失敗時は両方ロールバックする。
`signup_private.normalize_username(text)` をAuthトリガーとプロフィール検証トリガーで再利用する。
名前のINSERT／値が変わるUPDATEに適用し、既存の不正・未設定名は一括更新しない。
名前を含まない更新と `username = username` は既存の不正名でも継続できる。

既存の所有者・テーブル/列ACL・RLSを変更しない。
AuthトリガーのOID・ACLをCREATE OR REPLACEで保持し、postgres所有・SECURITY DEFINER・空search_pathを維持する。
新しいprivate schemaはPostgREST公開スキーマに追加しない。
本人の直接UPDATEに必要なUSAGEと純粋な検証関数のEXECUTEだけをauthenticated/service_roleへ付与する。
anonやPUBLICにEXECUTEを付与しない。新しいトリガー関数はSECURITY INVOKER。
名前の変更は引き続き本人のSupabase UPDATEで可能。Authメタデータの変更は名前変更手段ではない。

既存のプロフィールSELECTは匿名にも公開されている。今回、公開範囲は変更しない。
グループとチャットは取得時のプロフィール名、Pushは生成時のスナップショット名を使う。
生成済み通知は名前変更で書き換えない。

## 安全な適用手順と互換性

共有DBへの接続・適用はこの実装作業に含まない。将来の適用時は次の順序とする。

1. バックアップと復旧手順、台帳39本までの適用状況・所有者・ACL・RLSを承認された環境で確認する。
2. 名前入力と新しい認証クライアントの接続を完成させ、隔離環境で検証する。
3. 登録トラフィックを停止する。新クライアントを配布し、旧クライアントの登録を停止・更新必須にする。
   管理用ユーザー作成・テストfixtureも名前付きに切り替える。
4. 台帳検証後、postgresで新規migrationのみを1トランザクションで適用する。
   ロック待ち等で失敗した場合は全体を取り消し、原因解消後に再実行する。
5. 登録・名前変更・拒否・保存失敗のロールバックと既存ユーザーのログイン・暇状態・チャット・通知を確認する。
6. DBとフロントの双方の検証後、登録を再開する。

適用後、名前なしの旧クライアントはDBでも登録を拒否される。完全な後方互換性はない。
新クライアントを先に動かした場合、旧DBは名前付きmetadataを保存できるが、DBでの強制検証はmigration後となる。
旧アプリだけへのロールバックは名前なし登録を復旧しない。障害時は登録停止を維持し、
レビューした前進修正またはバックアップ復旧を行う。過去migrationの再適用で戻さない。
既存データを残すため、全行へのNOT NULL/CHECK追加は行わない。

## 検証入口

- `npm test`：登録メタデータ・入力規則・ログアウトガードの単体試験を既存Offlineランナーに登録。
- `npm run test:signup`：使い捨てPG17・GoTrue・PostgRESTで全40本の再構築と39→40の更新を検証。
  実認証クライアントの登録、直接登録による検証迂回の拒否、同名、本人更新、他人更新拒否、
  DB保存障害の注入とロールバック、既存不正名でのログイン・暇変更・チャット・通知outboxを確認。
  新設した `backend-signup` CIジョブで実行する。ローカルDocker以外の接続先は受け付けない。
- `npm run test:db`：既存の部分スキーマDB回帰。これ単独では新規Authトリガーを検証しない。
- `node scripts/db/ledger.mjs`：全40本のハッシュ・依存関係。

実Push・端末画面はこの統合環境の対象外。
メール確認必須構成は追加レビューで隔離SMTPを含めて検証済み。
タイマーは歴史的な39本の再構築/更新試験を保持し、最新40本で同じHTTP回帰を実行するシナリオも追加した。

## 初回実装時の検証結果（追加レビュー前）

`feat/signup-display-name`、ベース `056781cfd986e0c8b88e9d32448468ded58585ca` に対する未コミット作業ツリーでのローカル結果。
Windows、Node 24.15.0。GitHub Actionsは未実行。

| 検証 | 結果 |
| --- | --- |
| `npm run typecheck` / `npm run lint` | 成功 |
| `npm test` | 23ファイル・412件成功、fail/cancelled/skipped/todoは0 |
| `npm run test:db` | SQL 7本・setup 17項目・タイマー並行5ケース成功、cleanup成功 |
| `npm run test:signup` | 64件成功、fail/cancelled/skipped/todoは0。全40本の再構築と39→40更新の両方成功 |
| `node scripts/db/ledger.mjs` | 40本のハッシュ・依存関係検証成功。過去migrationの変更なし |
| `git diff --check` | 成功 |

実Auth登録で31入力ケースを両環境で検証し、追加でUnicode境界値のJS/SQL一致、
直接INSERTのNULL拒否、実PostgRESTの本人更新と不正値拒否、他人の更新拒否、
別のDB保存障害の注入によるAuth/プロフィールのロールバックを確認した。
更新シナリオではpublicの関数OID・所有者・ACL・security設定、テーブル/列ACL・RLS・ポリシーと
既存プロフィールの値が適用前後で一致。既存の空文字名でのログイン・本人の別項目更新・チャット、
空文字/NULL名での暇状態変更と、暇ON/チャット通知outbox生成も成功した。
通知ワーカーの既存Offline試験は成功しているが、今回の実Auth/DB試験はoutboxまでであり実Push配信ではない。

ローカル証跡は `.runtime/signup-integration-final.log`、`.runtime/signup-offline-final-report.json`、
`.runtime/signup-static-final.log`、既存DBランナーの `.runtime/backend-db/0ec27cd6-4265-4a6f-ba26-95031c8d4d6b/report.json`。
初回はfixture生成時の文字コード変換でUnicodeが置換されて失敗し、fixtureをエスケープ表現に修正した。
上記はその後の最終版の結果。テスト用コンテナ・ネットワークは終了時に削除済み。

## 変更ファイル

- 認証：`lib/auth.ts`、`lib/display-name.ts`
- DB：`supabase/migrations/20261211000000_signup_display_name.sql`、`supabase/management/migration-ledger.json`
- 新規試験・隔離基盤：`tests/test-signup-display-name.ts`、`tests/test-signup-display-name-integration.mjs`、`tests/fixtures/display-name-cases.json`、`tests/helpers/issue36-stack.mjs`
- 既存試験の互換対応：`tests/test-logout.ts`、`tests/test-device-verifier-integration.mjs`、`tests/test-device-registration-recovery-integration.mjs`、`tests/test-custom-free-timer-integration.mjs`
- 実行・CI：`package.json`、`scripts/test-offline.mjs`、`.github/workflows/ci.yml`
- 文書：`docs/signup-display-name.md`、`docs/testing/backend-test-matrix.md`

既存の未追跡ログ4件はSHA-256一致を確認して保持した。コミット・Push・PR作成・共有DBへの接続/適用は行っていない。

## コミット前の追加レビュー

製品の認証クライアント・検証関数・migration本文は今回変更していない。
検証範囲とCIの失敗検知を補強した。Issue #54のバックエンド実装とフロント残作業の境界は上記のとおり。

以下が追加レビュー後の最新結果。初回実装時の412件/64件の記録とは区別する。
同じ未コミット作業ツリー、Windows / Node 24.15.0で実行。GitHub Actions上の結果ではない。

| 最終検証 | 件数・結果 |
| --- | --- |
| 型チェック / Lint / 差分検査 | 全て成功 |
| Offline | 23ファイル・429件成功 |
| 登録・権限・メール確認の実Auth/DB統合 | 101件成功（48入力×2構成、2構成のロール試験、親2件、メール確認1件） |
| タイマーの実Auth/HTTP/DB回帰 | 38件成功。39本新規適用、38→39更新、最新40本、異常終了時cleanup |
| 既存DB回帰 | SQL 7本・setup 17項目・タイマー並行5ケース成功、cleanup成功 |
| migration台帳 | 全40本のハッシュ・依存順検証成功。今回migration/台帳変更なし |
| CI失敗伝播の障害注入 | 修正前は終了23が0、修正後は23。期待どおりの結果 |

最終の全件実行はfail/cancelled/skipped/todoがすべて0。
途中のメール試験では設定相違により1件失敗し、診断用の対象限定実行でも同じ問題を再現した。
修正後は対象限定1件と最終全件101件の両方が成功している。
CI障害注入の終了23は期待する失敗を正しく検出する検査であり、残存する失敗ではない。

最新証跡：`.runtime/signup-review-integration-final.log`、`.runtime/signup-review-timer.log`、
`.runtime/signup-review-offline-report.json`、`.runtime/signup-review-static-final.log`、
`.runtime/backend-db/249c9fbb-3d3c-491e-b2c4-4f616bd74a6b/report.json`。
この追加レビューで変更したのは、隔離基盤・統合試験・共通fixture・タイマー試験・Offline登録説明・CI・文書2件の計8ファイル。

### 再現・修正した問題

1. **CIのパイプラインが失敗を隠す問題**：シェル未指定の`test | tee`では終了23が0になることを、
   ネットワークなしの使い捨てコンテナで修正前に再現した。
   両テストステップに`shell: bash`を明示し、GitHubが`pipefail`付きで実行する設定へ修正。
   修正後、同じ終了23を23として伝播することを確認した。
   [GitHubのシェル仕様](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idstepsshell)。
   証跡：`.runtime/signup-review-ci-pipeline.json`。
2. **追加したメール試験のURL設定相違**：SMTP受信・プロフィール保存・未確認ログイン拒否は成功したが、
   GoTrue既定の確認リンク`/verify`と隔離ゲートウェイの`/auth/v1/verify`が一致せず初回試験が失敗。
   トークン値を出さずパスだけを診断して再現し、隔離構成の`GOTRUE_MAILER_URLPATHS_CONFIRMATION`を
   `/auth/v1/verify`へ設定した。URLの検査を取り除かず、修正後の実SMTP→確認API→ログインを成功させた。
   証跡：`.runtime/signup-review-integration-before-mail-fix.log`、`.runtime/signup-review-mail-diagnostic.log`、
   `.runtime/signup-review-mail-after-fix.log`。

### 追加した検証範囲

- 同じ未加工入力48件をJavaScriptと実Auth/DBへ渡して受理/拒否・正規化後の値を比較。
  有効値もJSでtrimしてからDBへ渡さず、DB自身の正規化を検証する。
  1/30/31コードポイント、日本語、絵文字・ZWJ・キーキャップ・結合文字、全角/Unicode空白、
  C0/C1・双方向制御・不可視文字、NULL・数値・真偽値・配列・オブジェクトを含む。
  さらに128個のUnicode境界サンプルを各スキーマでJS/SQL関数比較する。
- 39本環境で実Authから作成した空文字名・NULL名の両アカウントを40本へ更新し、
  両方の実ログイン、暇状態変更、本人による名前以外の更新と`username=username`を確認。
- 本人の名前更新は成功、他人はRLSで更新0件、匿名とservice_roleはSQLロール・実PostgRESTの両方で拒否。
- 台帳順の全40本適用と39→40の適用バージョン一覧を検査。
  既存public/push_private/chat_privateの関数OID・シグネチャ・戻り値・所有者・ACL・SECURITY DEFINER・
  search_pathと、変更対象のAuthトリガー以外の関数本体を適用前後で比較。
  既存プロフィール、テーブル/列ACL、RLS・ポリシーも不変。
- メール確認必須のGoTrueと隔離Mailpitを使い、実メールのトークンで`verifyOtp`を実行。
  登録直後のセッションなし、確認前のプロフィール保存とログイン拒否、確認後のログイン・プロフィール取得、
  同一トークンの再利用拒否を検証。DBの確認日時を直接書き換えず、メール送信先は隔離SMTPだけ。
- 元のタイマー26件を保持し、最新40本の実HTTP/DBシナリオを追加して38件に拡張。
  元の63箇所のassertは維持。新シナリオだけ、意図したAuthトリガーの本体変更を比較対象から除外し、
  その所有者・ACL・security設定と他の関数本体は引き続き比較する。
- CI既存3ジョブの定義が変更されていないこと、元のOffline22ファイルが23ファイル中に全て残ること、
  意図しないskip/onlyがないことを検査。証跡：`.runtime/signup-review-ci-audit.json`。

### 残存する確認事項

GitHub Actionsそのもの、外部SMTPの到達・運用、ブラウザ/実機での確認リンクからの復帰、実Push・実画面は未検証。
隔離メール試験は実メール内のトークンを確認APIへ渡す方式で、ブラウザのリダイレクトやアプリのdeep linkを検証しない。
固定Unicode表の許可・拒否範囲は入力仕様に記載。タグ付き旗や補助異体字セレクタ等は許可範囲外。
新規登録画面は未完成のため、共有DB適用・機能公開・Issue #54全体の完了扱いは行わない。
