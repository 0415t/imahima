# バックエンドテスト管理表

## Web認証（未コミットのローカル検証）

`feat/web-auth`、main `6ab3059` 起点。`logout.web.ts` と `supabase.web.ts` をMetroで選択し、
Supabase SDKの保存・復元・自動更新・Authイベントによるタブ間同期・`scope: local`のログアウトを利用する。
Webの独自状態はメモリ内の処理中・停止・エラー・セッション識別・revision・購読のみ。
独自Web Locks、永続ログアウト記録、二段階ログアウト、端末鍵・Push登録は追加しない。
既存モバイルの認証・鍵・管理ログアウト・Supabase設定・通知タスクは無変更。
RootLayoutの通知APIロードはネイティブの既存ガード内で同期実行し、Webはロード/登録しない。

SDKのログアウトが503等を返した場合、SDKがローカルセッションを消していても失敗として返し、
そのタブは再試行まで停止する。再試行時に別セッションへ変わっていた場合はそのセッションをログアウトしない。
再読み込みはSDK保存状態から起動する。永続的な失効再試行や、保存情報消失後のサーバー失効確認は対象外。
既に発行されたアクセストークンの即時失効、別オリジン間の同期、相反するタブ操作の全体的な順序保証は行わない。

`detectSessionInUrl: false` を維持。隔離SMTPの確認と、その後のパスワードログインを実Webアダプターで検証。
確認メールによる自動ログイン・本番リダイレクト設定は対象外。新規登録画面の表示名未接続も変更しない。
CORS、Vercel設定、DBマイグレーション、バックエンド、共有DB・本番環境には変更を加えない。

既存Offlineランナーに `test-web-logout.ts` を登録し、既存表示テストへWebでのネイティブAPI非ロードを追加。
状態テストは起動・認証連打・同一セッションの更新・別セッション/タブの切替・失敗の維持/再試行・保存拒否・
通知アダプターの副作用なしを確認。既存のネイティブ認証・端末鍵・ログアウト・通知回帰も継続実行。
実Authは既存 `backend-signup` のメール確認テストを拡張し、Web設定・復元・期限更新・実SDKの503後の挙動を検証。
HTTPヘルパーはログアウトの204応答を扱えるよう空ボディへ対応。新しいCIジョブ・DB基盤・ブラウザ依存は追加しない。

ローカル結果：Offline 24ファイル・439件成功、全登録/権限/メール確認統合106件成功。
型チェック・Lint・Web export・台帳41本・`git diff --check`も成功。
Web出力はWeb用認証・自動更新設定を選択し、端末鍵/管理ログアウトコードを含まない。
Metroの依存収集により未使用通知ライブラリのコードは残るが、Web通知アダプターとRootLayoutのガードで実行しない。
秘密情報スキャンはローカルenv 13ファイルと出力30ファイルを照合し、service role・DB URL・テストパスワード・
JWT secretの値一致、DB接続文字列/秘密鍵/secret API keyのパターン、envファイル・ソースマップの混入はいずれも0。
秘密情報は値を出力せず、名前と一致有無のみを記録。これは今回の成果物の検査であり将来のビルドを保証しない。

実ブラウザ検証は `.runtime/web-auth-browser.mjs` から既存の隔離Authスタックを利用するローカル作業証跡。
既存distの公開接続先を配信メモリ上だけで隔離先へ置換し、同一オリジンのローカルプロキシ経由で実Authに接続する。
本番通信を遮断し、実運用のCORS・公開設定の検証とは区別する。ブラウザ検証は既存CIの成功には含めない。
Chrome headlessで7ケース成功：未ログイン起動/Web解決、URLトークン非採用、実ログイン/プロフィール/再読込、
2タブ復元、ログアウト同期と別ユーザー切替後の遅延旧応答破棄、503失敗/再試行、Auth保存キーの読み取り拒否。
外部通信・端末管理API通信は0件、検証ブラウザ/サーバー/隔離Authは終了済み。
ブラウザ用補助検証の初回はモジュール識別や遅延応答の接続枠占有で失敗し、検証側を修正して全件成功。
実Authヘルパーの初回204空応答失敗も修正後に対象限定と全106件を再実行して成功。
セルフレビューでモバイル専用ソースとバックエンド/DBに差分がないこと、独自の保存キー/排他制御がないことを確認。
実機iOS/Android、Chrome以外のブラウザ、本番のメール遷移・CORSは未検証。
証跡：`.runtime/web-auth-{offline.log,signup-full.tap,integration.tap,export.log,browser.json,secret-scan.json}`。

## プロフィール参照制限（migration 41）

`fix/profile-read-access`、最新main `9e481cd` 起点の未コミット作業ツリー。
既存の `backend-signup` / `npm run test:signup` に `profile_read_permissions.test.sql` と実PostgREST検証を登録。
全41本の再構築と、既存データを持つ39→40→41更新で実行する。新しいCIジョブ・DB基盤は追加しない。
部分fixtureの `test:db` ではこのSQLを実行せず、必須signupジョブが担当することを登録表に明記。

検証対象は未認証拒否、本人の参照・許可列更新、共通の未アーカイブグループ、グループ外拒否、
双方の退出、複数グループ、再参加・アーカイブ、他人の編集拒否、閲覧者ID偽装・追加PERMISSIVEポリシーによる迂回拒否。
暇状態・終了予定にも同じRLSが適用される。実PostgRESTでは退出前後に別リクエストで取得する。
退出済み送信者は他の共通グループがなければ `sender: null` となるが、チャット本文・履歴・イベントは維持する。
40→41更新前後の `profiles`・旧`users`・メッセージ・イベントの保存データを比較する。
本人の許可列編集は新しい全スキーマSQLで検証し、既存の延期中プロフィール権限テストの基盤は拡張しない。

ホームは既存のフォーカス・復帰・30秒周期の再取得を維持。取得失敗時は古い一覧を消去し、既存の表示テストを更新。
新しいRealtime・キャッシュ管理は追加しない。既に取得されたデータの取り消しは行えず、退出後の画面更新は次回取得時となる。
現行リポジトリにはチャット表示画面がなく、`sender: null` の実画面動作は未検証。API契約上は既存のNULL許容形式を維持する。
共有DB適用・Push有効化・コミット・Push・マージは未実施。以下の結果はローカル検証でありGitHub Actions成功を意味しない。

ローカル検証結果：Offline 23ファイル・429件、登録/権限/メール確認の統合105件、
最終版の既存データ付き更新再検証52件、最新全41本のタイマーHTTP回帰12件が成功。
既存DB SQL 7本・並行5ケース、型チェック・Lint・台帳41本/台帳テスト11件、`git diff --check` も成功。
全成功実行のfail/cancelled/skipped/todoは0。初回Offlineはサンドボックス内のtsx起動エラーで失敗し、
通常ローカル権限で全件再実行して成功。タイマー比較は41で意図的に変更したチャットRPC本文のハッシュ差で
初回失敗し、既存比較の除外対象を4本の本文だけに限定して再実行成功。RPCのOID・所有者・ACL・設定は引き続き比較する。
途中の自動承認レビュー利用上限エラーによる再実行中断は、再開後に最終更新検証を完了。
証跡は `.runtime/profile-read-{offline.log,signup.tap,upgrade-final.tap,timer.tap,db.log}` と既存DBランナーのreport。
セルフレビューで過去40本の無変更、チャットRPC4本の変更がformatterへのactor引数追加のみであることを確認。

## Issue #60 ログアウト残存統合検証

最新main `488457b74a0e0e64f630fbd220efe1a13020c04d` を基準とする隔離ローカル検証は
[専用記録](issue60-logout-integration.md)で管理する。
署名付き初回鍵登録競合、歴史的ワーカー障害プロファイル、現行通常ログアウトを通す追加プロファイルを区別する。
追加の入口は `IMAHIMA_CURRENT_LOGOUT_WORKER_FAULTS_ONLY=1 node --test tests/test-chat-push-integration.mjs`。
この記録をGitHub ActionsやIssue #50の実機成功として扱わない。

## Issue #54 表示名登録の追加検証（最新）

### ローカル検証（コミット前の作業ツリー）

`feat/signup-display-name` の追加レビュー後のローカル未コミット作業ツリーでは、Offlineは23ファイル・429件成功。
既存のStatic/Offline/DBジョブを変更せず、`backend-signup` に全40本の再構築・39→40更新・実Auth/PostgREST・
隔離SMTPによるメール確認必須構成を追加。`npm run test:signup` は101件成功。
共通の未加工48入力×2構成とUnicode境界128入力×2構成でJS/DBを比較し、本人/他人/匿名/service_roleの権限を確認した。
タイマーの実Auth/HTTP/DB試験は歴史的39本・38→39と最新40本の全38件成功。
既存DB SQL 7本・setup 17項目・並行5ケース、型チェック・Lint・台帳40本も成功。
最終実行のfail/cancelled/skipped/todoは全て0。元のOffline22ファイルと元のタイマー63箇所のassertを保持。
CIの`tee`による失敗隠蔽を修正前後で再現・検証し、`shell: bash`を明示して失敗を伝播させた。
メール試験の初回は隔離環境の確認URL設定相違で失敗したが、修正後の対象限定・全件実行とも成功。
上記はローカル作業ツリーの結果であり、以下のGitHub Actionsの結果とは区別する。
以下の412/64件やタイマー等の過去記録は、各対象SHA/実装段階の結果として保持する。

### GitHub Actions（コミット済みリビジョン）

対象コミット：`7b8aec83bced5c918b9ccfe2dcb878a8095bdb43`。
[CI Pipeline #95](https://github.com/0415t/imahima/actions/runs/46235838448) は成功。

| ジョブ | CI結果 |
| --- | --- |
| `backend-static` | 成功 |
| `backend-offline` | 成功 |
| `backend-db` | 成功 |
| `backend-signup` | 成功 |

このCI結果は上記SHAに対する記録であり、追加修正後のHEADへ成功を転記しない。
仕様・適用順序・検証範囲・証跡・変更ファイルは [表示名登録](../signup-display-name.md) を参照。

## 判定と実行環境

Lv.1 は単体、Lv.2 はDB結合、Lv.3 は機能結合、Lv.4 はバックエンド全体結合、Lv.5 はフロント・バックエンド結合、Lv.6 はE2E・実機テスト。

## PR #57時点の構成と検証状態（過去記録）

`origin/main` の `9b65934a92486cde0c0a3b736f23afaa358a7da0` に暇タイマー仕様変更を加えた作業ツリーを対象とする。必須CIは `backend-static`、`backend-offline`、`backend-db` の3ジョブを維持する。Offlineの必須登録は22ファイル、DBはSQL 7本・setup 17項目とタイマー並行テスト5ケース。台帳のOffline検査やこの部分適用DBテストは全migrationのDB適用を検証しない。

下の機能別マトリクスと「実行証跡と更新」の成功結果は、明記した過去SHAの記録として保持する。現行SHAに対するGitHub Actionsの結果は本更新では未検証で、過去の277件成功を現行22ファイルの結果として転記しない。今回のローカル検証は任意時間タイマーの追加検証節で管理し、CI成功と区別する。同節以外の専用環境が必要な延期DB・Integration・Deviceは現行SHAでは未検証。

## 任意時間タイマーの追加検証

この節は `feat/custom-free-timer` の初回実装範囲。下の過去SHAのマトリクスとは分けて管理する。初回ローカル検証時の結果を以下に保持する。既存workflowの `npm test` / `npm run test:db` に以下を必須登録している。PR #57のCodeRabbit指摘への追加修正と最新結果は次節で管理する。

| ID | 内容・境界 | 実行入口 |
| --- | --- | --- |
| CUSTOM-TIMER-API | 整数1/1440分、任意45分、null/省略、範囲外・小数・文字列・真偽値等の拒否。両延長APIの409 `free-timer-limit` | Offlineの `test-profile-toggle.ts`、`test-extend-from-notification.ts` |
| CUSTOM-TIMER-NOTIFY | 1〜5分の通知文言、上限拒否時の専用結果・再試行なし・バックグラウンド通知 | Offlineの `test-free-end-{action,notifications}.ts`、`test-notification-runtime.ts` |
| CUSTOM-TIMER-DB | 実RPCの1/1440分・再ON・無制限・OFF・自動OFF・短時間claim・二重確保防止・claim状態。両経路の24時間ちょうど/1us超過、拒否時のプロフィール/claim/イベント/outbox不変、既存RPCのOID・所有者・ACL・security/search_path維持 | 必須SQL `custom_free_timer.test.sql`、DO 7ブロック、rollback必須 |
| CUSTOM-TIMER-RACE | 通常/通常、通常/通知、通知/通知の競合で1件だけ成功し上限を突破しない。通常・通知のロック待機中の期限切れを拒否 | DBランナーから `tests/helpers/custom-timer-concurrency.mjs` を実行、5ケース必須 |
| CUSTOM-TIMER-FULL | 台帳順で39本を空のアプリDBへ適用。別環境では38本＋実Authユーザー・グループ・ON期間・送信済みclaim・outboxを用意し、新規39本目だけ適用。既存データ不変、public/push_privateの57関数のOID・所有者・ACL・security/config・シグネチャおよび変更対象外の本体を比較 | 手動 `node --test tests/test-custom-free-timer-integration.mjs`、専用PG17/GoTrue/PostgREST |
| CUSTOM-TIMER-HTTP | 製品Express entrypoint→実Auth→実DB。1/1440/45分・null/省略・再ON・不正入力400（ON/OFF）、両延長の409と `free-timer-limit`・拒否時データ不変、30分延長成功・通知二重延長拒否・自動OFF・期限切れ再ON・RPC権限拒否 | 同上。設定と通常延長はPostgREST、通知延長は実セッション検証と専用PGラッパー。HTTP/RPCモックなし |

DBの境界値テストは、rollback専用トランザクション内でインストール済みRPCの `clock_timestamp()` 式だけを固定時刻へ置き換え、厳密な等号と1us超過を検証する。DDLはrollbackされる。並行テストは元のRPCと実時計を使い、`pg_stat_activity` で実際のロック待ちを確認してから解放する。共有DB・実Pushは使用しない。

ローカル証跡は `.runtime/custom-free-timer/offline/report.json` と `.runtime/custom-free-timer/db/report.json`。サンドボックス内ではtsxのユーザー情報取得とGit所有者判定で起動できなかったため、通常ユーザー権限で再実行した。Docker停止時の初回失敗後、ローカルDockerを起動して検証した。全migrationの通し適用と実HTTP→実RPCは上記の専用手動プロファイルで実行する。実機通知は未検証。

| ローカル検証（上記main HEAD＋未コミット変更、Windows x64、Node 24.15.0） | 結果 |
| --- | --- |
| `npm run typecheck` / `npm run lint` | 成功 |
| `npm test` | 22ファイル・369件成功、fail/cancelled/skipped/todoすべて0 |
| `npm run test:db` | setup 17項目・SQL 7本成功。新規SQLはDO 7ブロック・rollback・完了マーカー確認。並行5ケース成功、コンテナcleanup成功 |
| `node scripts/db/ledger.mjs` / `git diff --check` | 台帳39本のハッシュ・依存検証と差分検査に成功 |
| `node --test --test-reporter=tap tests/test-custom-free-timer-integration.mjs` | 最終再実行で25件成功（親2件＋fresh 11ケース＋upgrade 12ケース）、fail/cancelled/skipped/todoすべて0。両環境とも39本適用・57関数の設定比較・外向き通信ガード・コンテナ/ネットワークcleanup成功。upgradeでは既存データの完全一致も確認 |
| GitHub Actions / 実機 | 未実行。上記はローカル結果でありCI成功の記録にはしない |

専用手動プロファイルの証跡は `.runtime/custom-free-timer/integration/fresh-39.json` と `upgrade-38-to-39.json`。各migrationのCOMMIT後に適用済みversionを記録し、39本の台帳と一致を検査する。台帳は既存監査で固定された依存順であり、ファイル名の単純ソート順ではない。実環境への接続やそのスキーマ差分の検査は行わず、既存環境の更新検証は隔離環境で再現した38本適用済みスキーマを対象とする。

追加テストの準備段階では、新規グループ参加の成功値を200と誤認していた期待値を既存の201へ修正した。また、既存隔離基盤の固定JWT issuerが製品entrypointの `SUPABASE_URL` 由来のissuerと異なり通知延長が401になったため、このテストに限ってGoTrueのissuerを実際のループバックゲートウェイURLへ合わせるオプションを追加した。認証チェックや製品コードは変更していない。途中の実行ではタイムアウトによる中断もあり、その失敗証跡を残したうえで最終再実行し、両環境とも成功した。各JSONの最終 `status` と `cleanup` を成功判定に使う。最終TAPログは `.runtime/custom-free-timer-integration-final.log`。既存未追跡ログ4本のSHA-256は実行前後で一致した。

全39本の適用・API検証でも通知ワーカーとCronの自動実行は止め、実Pushは送らない。自動OFF関数自体を呼んだ状態遷移を検証する。短時間通知の取りこぼし制約は [API仕様書](../../server/README.md) に明記し、通知方式は変更しない。

## PR #57 CodeRabbit Minor 4件の追加検証

対象は `5c1a3b99de3a4384c0b581280c6f9a4bee4c9c48` に追加した未コミット変更。元のコミットでは [Actions run 46228649956](https://github.com/0415t/imahima/actions/runs/46228649956) のStatic・Offline・DBが成功したが、今回の修正にその成功を転記しない。以下はWindows x64、Node 24.15.0のローカル検証。

| 指摘 / ID | 修正前の再現 | 修正・検証範囲 |
| --- | --- | --- |
| 1 / CUSTOM-TIMER-FOREGROUND | 実layoutソースを読み込む回帰テストで、timer-limitでも表示が0回。完了後のリスナー再到着では再リクエストが発生する既存挙動も確認 | 既存の延長結果だけでAlert表示。同じ通知応答を終端結果後に再処理しない。起動時取得とリスナーの同時/遅延到着でもリクエスト1回。表示API失敗時も保存済み応答を消去し、起動effect再登録時は再送しない |
| 2 / CUSTOM-TIMER-REFRESH | onChangedが同期例外を出すと、両延長クライアントのtimer-limitがserver-errorに変わる | 上限結果を先に分類し、その分岐の更新通知例外だけを隔離。onChangedの呼び出しを維持し、再試行なし。layoutとの結合でも表示・応答消去・再起動時の再送なしを確認 |
| 3 / CUSTOM-TIMER-ROLLOUT | 旧mainの実APIソースに新RPCの上限エラーを返す依存を注入し、両HTTP経路で500を再現。台帳の順序要件テストも修正前に失敗 | 新APIデプロイ→旧API全台のdrain/停止確認→新migration→両者更新の検証後に機能公開、を39本目のpreconditionsとAPI仕様書へ明記。ファイル名・SQL本文・依存関係・SQLハッシュは変更しない |
| 4 / CUSTOM-TIMER-CLEANUP | 修正前の実finallyブロックを抽出し、終了code 23を注入するとagent.destroy/stack.stopがともに未呼出となることをスタブで再現（実リソースを残す再現はしない） | 各後片付けを独立して試行し、元の終了異常を伝播。複数失敗は元のエラーを先頭に保持したAggregateError。終了拒否・agent/stack失敗のOffline障害注入と、実HTTP子プロセスのcode 23＋実隔離スタックでの削除検証を追加 |

| 検証 | 結果・証跡 |
| --- | --- |
| 修正前 | 通知系26件中5件が狙いどおり失敗。台帳順序要件も失敗。`.runtime/coderabbit-timer/before-notifications.log`、`before-ledger.log`、`before-rollout-cleanup.json` |
| 対象回帰 | `test-free-end-action.ts`、`test-notification-runtime.ts`、`test-migration-ledger.mjs`、`test-issue36-process.mjs` の43件成功、失敗/取消/skip/TODOなし。`.runtime/coderabbit-timer/after-targeted.log` |
| Offline全体 | 22ファイル・378件成功、失敗/取消/skip/TODOなし。`.runtime/coderabbit-timer/offline/report.json` |
| DB | setup 17項目・SQL 7本・並行5ケース成功、cleanup成功。`.runtime/coderabbit-timer/db/report.json` |
| Static / 台帳 | `npm run typecheck`、`npm run lint`、`node scripts/db/ledger.mjs`、`git diff --check` 成功。ローカルの `node_modules/expo/tsconfig.base.json` を解決でき、CodeRabbit環境の設定ファイル不足は再現しない |
| 実HTTP→DB / 実障害注入 | 26件成功、失敗/取消/skip/TODOなし。全39本適用・38→39更新・57関数の設定比較・実HTTPの両延長409も成功。追加した障害注入では終了code 23のエラー伝播、agent破棄、実コンテナ/ネットワークが0件になることを確認。`.runtime/coderabbit-timer/integration.log`、`integration/{fresh-39,upgrade-38-to-39}.json`、`cleanup-fault.json` |

新規cleanupヘルパーは既存の必須Offlineファイルと手動統合テストの双方から使用する。テストファイルの新規登録やCI workflow変更は不要。ネイティブAlertはモックで検証し、実機表示は未確認。更新リスナー自体の失敗はログに残し、その画面の更新成功までは保証しない。短時間通知のポーリング制約は変更しない。この節はコミット前のローカル検証記録であり、PRの最新CI結果とは区別する。レビューのResolve、マージ、共有DB接続/適用は未実施。

## 機能別テストカバレッジマトリクス

判定は末尾の実行証跡に記載した基準SHA `15ee3717c685f1f4eac9776b0cab71939e0d5be8` に対するもの。機能全体の保証範囲は直下の対応表で確認する。後続コミットへの成功の転記は行わない。

- **CI済** は、そのセルに対応付けたテストがすべて必須CIで成功した状態。
- **手動済** は、対応する対象SHAと成功証跡を確認できる手動実行。
- **一部（CI）** は、対応するテストの一部がCIで成功し、残りの同レベルの検証が未実行または未整備の状態。**一部** は、部分実装・部分検証のみを確認できる状態。
- **未検証** は、該当テストが存在し、基準SHAの成功証跡を確認できない状態。
- **未実装** は、該当レベルのテストを確認できない状態。**対象外** は、そのレベルでの検証を計画していない状態。今回、対象外と断定できるセルは設けていない。

| 機能 | Lv.1 | Lv.2 | Lv.3 | Lv.4 | Lv.5 | Lv.6 |
| --- | --- | --- | --- | --- | --- | --- |
| 認証・セッション | CI済 | 未検証 | 一部（CI） | 未検証 | 未実装 | 未実装 |
| プロフィール・暇状態 | CI済 | 一部（CI） | 一部（CI） | 未検証 | 未実装 | 未実装 |
| 暇タイマー・延長 | CI済 | 未検証 | 一部（CI） | 未検証 | 未実装 | 未実装 |
| グループ管理 | CI済 | 一部（CI） | 一部（CI） | 未検証 | 未実装 | 未実装 |
| チャット | CI済 | 一部（CI） | 一部（CI） | 未検証 | 未実装 | 未実装 |
| 暇ON通知 | CI済 | 未検証 | 一部（CI） | 未検証 | 未実装 | 未実装 |
| チャット通知 | CI済 | 未検証 | 未検証 | 一部 | 未実装 | 未実装 |
| 終了前通知 | CI済 | 未検証 | 一部（CI） | 未実装 | 未実装 | 未実装 |
| Push通知基盤 | CI済 | 未検証 | 一部（CI） | 未検証 | 未実装 | 一部 |

| 機能 | 対応するID・ファイルと未検証範囲 |
| --- | --- |
| 認証・セッション | Lv.1/3は `AUTH-01` と `AUTH-02`。端末ログアウトの `AUTH-02` は下記の基準SHA時点では未収録。Lv.2は `DB-PROFILE` 等の所有権・RLS、Lv.3は `INT-AUTH` の実Authとストレージ復元、Lv.4は `INT-CHAT` 等の実JWT経路が基準CIで未実行。実端末の復元は未整備 |
| プロフィール・暇状態 | Lv.1は `PROFILE-01`、Lv.3は `PROFILE-02`。Lv.2は `DB-GROUP` の暇表示のみ成功し、`DB-PROFILE` の保護列・権限は延期。Lv.3/4の実Auth・更新経路は `INT-AUTH`、`INT-MEMBER` に残る |
| 暇タイマー・延長 | Lv.1は `TIMER-02/03` と `PUSH-03`、Lv.3は `PROFILE-02`、`TIMER-01`。Lv.2の `DB-TIMER` と `DB-RACE`、Lv.3/4の `INT-AUTH` の延長経路は未実行。`DB-GROUP` の表示状態fixtureは実タイマー処理の検証に数えない |
| グループ管理 | Lv.1/3は `GROUP-01`。Lv.2は `DB-GROUP` 成功、`DB-RACE` の参加・退出競合は未実行。Lv.3は `DB-HTTP`、Lv.4は `INT-CHAT` のグループ回帰が未実行 |
| チャット | Lv.1/3は `CHAT-01`、Lv.3に `HTTP-01`。Lv.2は `DB-CHAT` 成功、`DB-RACE` の並行送信・削除等は未実行。Lv.3の `DB-HTTP`、Lv.4の `INT-CHAT` とRealtime配送は未実行 |
| 暇ON通知 | Lv.1/3は `MEMBER-PUSH-01/02`。Lv.2は `DB-OUTBOX`、`DB-RACE`、Lv.4は `INT-MEMBER` が未実行。実DBによる受信者・leaseと通常起動ワーカーの通し経路は基準CIの保証外 |
| チャット通知 | Lv.1: `CHAT-PUSH-01`. `INT-CHAT-PUSH` is implemented end to end in `tests/test-chat-push-integration.mjs` (actual JWT/API/DB/worker, mocked Expo). The baseline CI run does not execute this isolated Integration profile; do not copy manual success into historical CI cells. |
| 終了前通知 | Lv.1は `END-PUSH-01` と `PUSH-03`。Lv.2は `DB-TIMER`、Lv.3は `INT-END` と `DB-RACE` が未実行。実ワーカーと実DBの組合せはLv.3として管理し、独立したLv.4全体試験は未確認 |
| Push通知基盤 | Lv.1は `PUSH-02/03`、Lv.3は `PUSH-01`、`MEMBER-PUSH-02`。Lv.2の端末・キュー権限は `DB-OUTBOX` 等で未実行。Lv.4/6は `DEVICE-PUSH`。Expo受付スクリプトは存在するが基準SHAで未実行で、端末受信・操作のLv.6は手動確認を要する部分実装 |

全機能のLv.5は `UI-E2E` の未実装範囲。Lv.6の自動実機E2Eも未整備。表の「CI済」は対応する既存ケースの成功を示し、未知の異常系や機能の全仕様を網羅したことは意味しない。

現行CIの受入範囲は、`backend-db` による **Lv.2の実PostgreSQL結合**と、`backend-offline` による **Lv.1およびモックを利用したLv.3の機能結合**。Offlineでは実HTTPをループバックで使う場合も、DBや上流サービスは注入・模擬する。実HTTP/APIから実PostgreSQLまでを通るLv.3は手動検証の資産があり、CIへの追加は別Issueで扱う。Lv.4〜6、台帳全39マイグレーションの通し検証、延期中のSQL 6本は現行CIの対象外。

| プロファイル | 入口・前提 | CI |
| --- | --- | --- |
| Static | Node 24.15.0／npm 11.12.1。ルートで `npm ci`、`npm run typecheck`、`npm run lint`。lint用に `npm ci --prefix verification/group-chat-local` と `npm ci --prefix verification/issue35` も実行 | `backend-static` |
| Offline | `npm test`。ルートの依存のみ。ループバック、注入したAuth・DB応答、模擬Expoを利用 | `backend-offline` |
| DB | `npm run test:db`。ローカルLinux Dockerと固定版PostgreSQL 16で代表SQL 7本とタイマー並行5ケースを実行。残りのSQL／Nodeスクリプトは各行の専用環境で起動 | `backend-db`。今回のタイマー並行系も必須 |
| Integration | 専用Supabaseまたは承認済みの検証先。実Auth／PostgREST／Realtime、必要に応じて模擬Expo。既存環境を再利用する入口ではデータ・証跡の前提を確認 | 手動。自己完結したセットを任意CI候補とする |
| Device | 専用アカウントと端末。受信・表示・タップ後の挙動を実機で判定 | 手動 |

lintは追跡済みのJS／TS系ソースと、Gitが無視しない新規ソースを列挙する。フロント、サーバー、スクリプト、テスト、統合・検証コードが対象。Gitで無視する `node_modules/`、`.expo/`、生成済み `expo-env.d.ts`、`dist/`、`web-build/`、生成ネイティブフォルダ、`.runtime/`、ローカル専用検証コード・成果物は、クリーンなチェックアウトのソースに含まれない。TypeScriptは既存のルート設定でアプリ・サーバー・TSテストを検査する。Expo生成型が存在すれば取り込む。

## Offline 必須

各行は `npm test` の必須実行単位。ファイル名は `tests/` 基準。表中のシナリオは実装済み。個別のケース名・件数・結果はCIの `backend-offline` アーティファクトを参照する。テストまたはスイートにskip・TODOがある場合や、タイムアウト、取消、ゼロ件、不完全なTAPは失敗とする。

`tests/` 配下を再帰的に探索し、`test-*.拡張子`、`*.test.拡張子`、`*.spec.拡張子` のJS／TS系ファイルを登録チェックの候補にする。候補は [Offlineランナー](../../scripts/test-offline.mjs) の必須リストか、実行プロファイルと理由を記した対象外リストのどちらか一方に登録する。ファイルの欠落・未登録・二重登録は実行前に失敗する。テストの実行対象は必須リストで明示する。

| ID | シナリオ | Lv. | ファイル | 境界 |
| --- | --- | --- | --- | --- |
| AUTH-01 | Auth SDKの例外・応答を401/503に分類しルートへ伝播 | 1/3 | `test-auth-classification.ts` | SDKエラーと下流を注入 |
| AUTH-02 | 端末ログアウト、解除失敗と再試行、登録競合、通知延長の拒否、アカウント切替 | 1/3 | `test-logout.ts` | メモリストレージ、実Auth SDKと模擬HTTP、注入した端末登録処理 |
| PROFILE-01 | 暇表示の期限、取得失敗・逆順応答 | 1 | `test-availability-display.ts` | 仮想時計・取得モック |
| PROFILE-02 | toggle、明示ON/OFF、延長のHTTP契約 | 3 | `test-profile-toggle.ts` | Auth・RPC注入 |
| GROUP-01 | 作成・一覧・招待・参加・退出、actor・入力の検査 | 1/3 | `test-groups.ts` | Auth・RPC注入、版番号検査 |
| CHAT-01 | 送信・履歴・差分・削除、認可とエラー変換 | 1/3 | `test-chat.ts` | ループバックHTTP、Auth・DB注入 |
| HTTP-01 | Auth・所属・RPC期限、切断、遅延応答 | 3 | `test-timeouts.ts` | 上流モック、一部実SDK |
| TIMER-01 | 通知からの延長の認証、入力、結果変換 | 3 | `test-extend-from-notification.ts` | Auth・RPC注入 |
| TIMER-02 | 通知アクションからの延長と表示更新 | 1 | `test-free-end-action.ts` | 模擬セッション・HTTP |
| TIMER-03 | iOS・Android・Web分岐、重複処理防止 | 1 | `test-notification-runtime.ts` | ExpoとOSを模擬 |
| END-PUSH-01 | 終了前通知のclaim、取消、再試行 | 1 | `test-free-end-notifications.ts` | RPC・送信注入 |
| MEMBER-PUSH-01 | 暇ON宛先の適格性、部分受付・停止 | 1/3 | `test-member-free-notifications.ts` | RPC・送信モック |
| MEMBER-PUSH-02 | SDKのHTTP停止、部分受付・停止 | 3 | `test-member-free-transport.ts` | 実SDKとループバックの模擬Expo |
| CHAT-PUSH-01 | チャット宛先の逐次claim、期限・取消・停止 | 1 | `test-chat-message-notifications.ts` | RPC・送信注入 |
| PUSH-01 | 廃止済み手動テスト通知APIが404となること | 3 | `test-groups.ts` | ループバックHTTP、Auth・RPC注入。旧APIの認証・レート制限の検証は現行対象外 |
| PUSH-02 | Expo受付結果、無効トークン・部分受付 | 1 | `test-push-notification-service.ts` | SDKクライアント注入 |
| PUSH-03 | Android受信データ、claim再試行、通信期限 | 1/3 | `test-review13.ts` | 模擬端末とSDK、仮想時計 |
| SERVER-01 | 通常サーバーの依存配線とワーカー有効・無効 | 1 | `test-server-composition.ts` | 起動と下流を注入 |
| SERVER-02 | 通知の配線・停止、通信境界、cleanup | 1/3 | `test-member-free-review.mjs` | 注入とループバック |
| HARNESS-01 | ワーカー待機、拒否、タイムアウト | 1 | `test-worker-barrier.ts` | 補助コードの単体検証 |
| DEVICE-KEY-01 | 端末署名の固定ベクトル、入力・保護レベル・鍵状態の検査 | 1 | `test-device-key.ts` | ネイティブ境界を模擬。ネイティブコンパイル・実機動作の保証ではない |
| HARNESS-02 | Expressの正常終了・強制終了とclose待機後のcleanup | 1 | `test-issue36-process.mjs` | 子プロセスのテストダブル。実Dockerの後始末は別の統合検証 |
| LEDGER-01 | 台帳の固定prefix・依存順・適用前提・SQLハッシュ、追加migrationと改行差の検査 | 1 | `test-migration-ledger.mjs` | ファイルと一時fixtureのみ。DB接続・SQL適用なし。過去19ファイルのCI証跡には含まない |

手動Offlineの `node --import tsx --test tests/test-chat-review.mjs` は、一時クローンへのGit操作と一時ファイル作成を伴うため今回の必須セットから外す。Issue #35 のOfflineは `npm --prefix verification/issue35 run test:offline`。22本時点の履歴を前提とする検査は、現行39本の合格証跡として使用しない。

## DB・Integration・Device

`backend-db` は毎回作成したコンテナに対し、従来のグループ・チャット・端末復旧の8項目に加え、タイマー設定・延長・自動OFF・通知claim・通知延長・暇ON outbox・ロック時刻修正の7 migration、権限比較fixture、新規任意時間migrationを適用する（計17項目）。必須SQL 7本を直列実行した後、タイマー並行5ケースを実行する。コンテナはネットワークなし・公開ポートなし・データtmpfsで、SQLはコンテナ内のUnixソケットへ送る。全migration、実Auth・Realtime、通知ワーカーはそれぞれの専用環境で扱う。

新規 `supabase/tests/**/*.test.sql` は [DBランナー](../../scripts/test-db.mjs) の必須一覧または理由付きの延期一覧に登録する。必須テストが追加・変更された場合は、検証ブロック数と完了条件も確認する。ローカル実行では `.runtime/backend-db/` に実行ごとのJSONを保存し、`DB_TEST_REPORT` で保存先を指定できる。Docker接続先は既定のローカルソケット・Windows名前付きパイプに限定し、Docker環境変数による接続先の上書きやローカルDBの接続情報は使用しない。

実装状態と、下記の基準SHAにおける実行結果を分けて記載する。「未実行」は基準runでの状態を示し、過去の手動検証はその対象SHAと証跡で管理する。NodeのTSランナーは、特記がなければルートで `node --import tsx --test <file>` を使用。専用環境の作成手順は [サーバーREADME](../../server/README.md)、[ローカルチャット検証](../../verification/group-chat-local/README.md)、[Issue #35検証](../../verification/issue35/README.md) を参照。

| ID | シナリオ | Lv.／プロファイル | 実装状態・入口と前提 |
| --- | --- | --- | --- |
| DB-PROFILE | 保護列、所有者、書き込み権限 | 2／DB | 実装済み。 `profile_write_permissions.test.sql` |
| DB-GROUP | 作成・参加・退出、所属・暇表示 | 2／DB | 実装済み。 `group_mvp.test.sql`、`group_availability.test.sql` |
| DB-CHAT | 送信・重複・削除・quota・RLS | 2／DB | 実装済み。 `group_chat_mvp.test.sql` |
| DB-LOGOUT | 端末トークンの削除・RLS、他端末と他アカウントの分離、削除の再試行、暇状態の維持 | 2／DB | `logout_device_tokens.test.sql`。実テーブルとRPC、隔離Auth fixture |
| DB-DEVICE | 端末復旧DDLの制約・権限、登録・無効化RPC | 2／DB | `device_registration_recovery.test.sql`、`device_registration_rpc.test.sql`。必須SQL 7本のうち2本。限定fixtureと部分migrationであり、実GoTrueや後続migrationの検証ではない |
| DB-TIMER | 通知延長、claim期限・再試行 | 2／DB | 実装済み。 `extend_from_notification.test.sql`、`free_end_notification_claims.test.sql`、`group_timer_notifications.test.sql`、`notification_processing_retry.test.sql` |
| DB-OUTBOX | 暇ON／チャット宛先と更新の原子性、lease・backoff | 2/3／DB | 実装済み。 `member_free_notifications.test.sql` と `node --import tsx tests/test-chat-message-db.mjs`。後者は専用PG17、`ISSUE36_PG_BIN`、模擬Push |
| DB-RACE | 並行送信・退出・quota・通知claim・タイマー | 2/3／DB | 実装済み。 `tests/test-chat-db-concurrency.mjs`、`tests/test-group-db-concurrency.mjs` は `node <file>`。 `tests/test-member-free-concurrency.ts` は専用DB URL、`node --import tsx integration/test-notification-db-concurrency.ts` は隔離Docker DB |
| DB-HTTP | HTTP→実DBチャット、ロック期限 | 3／DB | 実装済み。 `tests/test-chat-db.ts` と `tests/test-chat-lock-timeout.mjs` の隔離PGケース。 `CHAT_ISOLATED_DB=1`、Auth注入・psql転送 |
| INT-AUTH | 登録、セッション復元、暇状態の延長 | 3/4／Integration | 実装済み。 `npm run test:login`、`test:persistence`、`test:integration:extend`。専用ユーザー・Auth、延長はAPI・DBも使用 |
| INT-CHAT | 実JWT、チャット／グループ、退出・アーカイブの権限、Realtime正負対照と再接続 | 4／Integration | 実装済み。 `tests/test-chat-db.ts` の `CHAT_LOCAL_DB=1` ケース、`verification/group-chat-local` の `test:integration`、`test:final`、`test:archive`、`test:timeouts`。診断は受信欠落を別途判定 |
| INT-MEMBER | 暇ON APIから実キュー／ワーカーと模擬Expoまで | 4／Integration | 実装済み。 `tests/test-member-free-{api,entrypoint,push-integration}.mjs`。専用Auth・DB・設定、同一実行で生成したentrypoint証跡が前提 |
| INT-END | 終了前通知の送信直前認可、フェンス・登録更新との競合、世代開始境界 | 3／Integration | `npm run test:integration:free-end` は `tests/test-chat-push-integration.mjs` の3種類の実ワーカー統合テストを実行する。専用GoTrue・PostgREST・PG17・Express、最終Expo HTTPのみ模擬。終了前通知はDBに用意したclaimを用いて、複数ページの配送、対象世代の除外、古い無効トークン応答による新登録の削除防止を検証。再試行・lease再取得・送信許可応答断は別実行 `IMAHIMA_WORKER_FAULTS_ONLY=1` のケースであり、通常コマンドの成功に含めない。受信者選定全仕様の網羅・実機配送は未保証 |
| INT-CHAT-PUSH | Actual JWT -> Express entrypoint/worker -> mocked Expo | 4/Integration | Implemented in `tests/test-chat-push-integration.mjs` with dedicated GoTrue/PostgREST/PG17 and actual workers. Final Expo HTTP only is mocked. Manual isolated evidence is separate from the baseline CI run; CI integration remains follow-up work. |
| DB-MIGRATIONS | 台帳全39本の空DB適用、既存データ付き更新、権限 | 2／DB | 部分実装。Issue #35の `verify:migrations` 等とSQL監査は過去の対象版・専用環境に依存。現行の全適用とアップグレードのCI証跡が未整備 |
| UI-E2E | 実ExpoアプリとAPI／Authの結合、セッションの復元 | 5／Integration | 未実装。モックによる表示・ストレージ検証あり |
| DEVICE-PUSH | Expo受付、端末受信、表示・操作 | 4/6／Device | 隔離統合テストでは Expo への最終送信を模擬。実機での受信と通知操作は Issue #50 で管理 |

## ローカルでの結果確認

リポジトリのルートで Node 24.15.0／npm 11.12.1 を使用する。Offlineにはルートの依存が必要で、未導入なら `npm ci` を実行する。Staticを再現するときは上記プロファイル表の検証用2ディレクトリにも `npm ci` を実行する。DBランナーはNode組込みAPIとローカルLinux Dockerを使用し、npm依存の追加導入は不要。共有DBのURL・認証情報や実Pushを使用しない。

以下はPowerShellの例。実行ごとに異なるディレクトリを使い、終了コードを直後に保存する。JSON内のSHAはHEADを示すため、未コミット変更がある場合は `git status --short` と差分も別途記録する。

```powershell
$runDirectory = ".runtime/local-tests/$(Get-Date -Format yyyyMMdd-HHmmss)-$([guid]::NewGuid().ToString('N'))"
$env:OFFLINE_TEST_REPORT = "$runDirectory/offline/report.json"
npm test
$offlineExit = $LASTEXITCODE
$offline = Get-Content -Raw $env:OFFLINE_TEST_REPORT | ConvertFrom-Json
$offlineExit
$offline | Select-Object sha, os, arch, node, npm, status, errors, counts
$offline.files | Select-Object file, status, exitCode, signal, timedOut

$env:DB_TEST_REPORT = "$runDirectory/db/report.json"
npm run test:db
$dbExit = $LASTEXITCODE
$db = Get-Content -Raw $env:DB_TEST_REPORT | ConvertFrom-Json
$dbExit
$db | Select-Object sha, os, arch, node, image, status, cleanup, error, failure, cleanupError
$db.setup
$db.tests
```

Offlineの成功条件は終了コード0、`status=passed`、`errors` が空、全22ファイルが成功し、`fail/cancelled/skipped/todo` がすべて0であること。失敗したファイルの `stdout`、`stderr`、`error`、`timedOut` をJSONで確認する。`OFFLINE_TEST_REPORT` 未指定時はJSONを保存せず、端末ログのみになる。

DBの成功条件は終了コード0、`status=passed`、setup 17項目とSQL 7本が成功し、各SQLの `completed=true`、`rollback=true`、`timerConcurrency.status=passed`（5ケース）、`cleanup=passed` であること。期待ブロック数は `group_mvp` 3、`group_availability` 2、`group_chat_mvp` 8、`logout_device_tokens` 3、`device_registration_recovery` 3、`device_registration_rpc` 8、`custom_free_timer` 7。失敗時は `failure` と各setup／testの `error`、`stderr`、`exitCode` を確認する。SQLの生ログは保存せず、SQLSTATE・入力行と安全な分類のみを残す。DB用環境変数の未指定時は `.runtime/backend-db/<runId>/report.json` が保存先になる。

`running`／`pending`／`interrupted` は成功ではない。JSONが存在しない場合も成功とせず、起動・出力先のエラーを確認する。cleanup失敗や中断時は同じ `DB_TEST_REPORT` を維持して `node scripts/test-db.mjs --cleanup` を実行し、JSONのcleanup結果を再確認する。接続先・コンテナ所有確認のガードは解除しない。確認後は `Remove-Item Env:OFFLINE_TEST_REPORT, Env:DB_TEST_REPORT` でこのセッションの出力先指定を解除できる。

GitHub Actionsでは各ジョブの終了結果と、常時保存する `backend-offline`／`backend-db` artifact内のJSONを照合する。版確認・依存導入などテスト開始前に失敗した場合、JSONがないこともあるためActionsの該当stepログを確認する。Push／PR作成前のローカル成功はGitHub Actions上の成功証跡ではない。

## PR #47 main integration check (2026-11-28)

Checked the working tree based on `3c34fac4e8f95fe3de9ad702c317507a2437548b` with main merge `a208a5a9deb8367f9f0d48c09c3b12bb6717f020` and the documentation adjustments here. YAML parsing, the three job names and their version-check steps, Offline registration count (22), DB SQL/setup counts (6/8), preservation of historical evidence and `git diff --check` passed. Application code, test implementations, migrations and runner registrations did not change in this integration, so full Offline/DB/Integration suites were not rerun. This static check does not establish test execution success for the merged HEAD; its Actions results must be checked separately.

## PR #56の過去のローカル検証（2026-11-28）

対象は `chore/issue-39-test-ci`、HEAD `09b67f58029d546a248c4a020afce8160090de94` に本CI workflow・管理表の未コミット変更を加えた作業ツリー。Windows x64、Node 24.15.0／npm 11.12.1。GitHub Actionsは未実行。下記はローカル成功であり、上記の過去SHAの機能別CI判定を更新する根拠にはしない。

| 検証 | 結果・証跡 |
| --- | --- |
| Static | `npm run typecheck`、`npm run lint` が終了コード0。既存の導入済み依存を使用し、pg解決エラーは再現せず。今回クリーンな `npm ci` は未実施。依存追加・lockfile変更なし |
| Offline | `npm test` が終了コード0。20ファイル・287件成功、fail／cancelled／skipped／todoは各0。JSONは `.runtime/issue39-mvp/offline/report.json`、端末ログは同ディレクトリの `run.log` |
| DB | `npm run test:db` が終了コード0。setup 4項目とSQL 3本成功、ブロック数3・2・8、全件完了マーカー・rollback確認、cleanup成功。JSONは `.runtime/issue39-mvp/db/report.json` |
| Workflow | 既存依存のjs-yamlでYAMLを解析し、3ジョブ名と版確認スクリプトの一致を確認。追加した版確認をGit Bashで実行して終了コード0。Ubuntu／Actions上での実行・artifact保存は未検証 |

初回のサンドボックス内テストはGitの所有者判定で開始前に停止したため、Git設定を変更せず通常ユーザー権限で再実行した。共有DBへの接続・変更、実Push送信は行っていない。ローカル成果物はGit管理対象外であり、別環境での再現時は上記手順で新しい証跡を採取する。

## 実行証跡と更新（過去の基準run）

基準は `main` の `15ee3717c685f1f4eac9776b0cab71939e0d5be8` と [Actions run 44941911947](https://github.com/0415t/imahima/actions/runs/44941911947)。OfflineとDBのJSONで、チェックアウトしたSHAが基準と一致することを確認した。

| 実行区分 | 基準runの結果 | 検証範囲・証跡 |
| --- | --- | --- |
| 必須CI・`backend-static` | 成功 | Node 24.15.0／npm 11.12.1 の照合、`npm ci`、TypeScript型チェック、全体lint |
| 必須CI・`backend-offline` | 19ファイル・277件成功。失敗・skip・TODO・取消は各0件 | 基準SHAに含まれるOffline必須テストのLv.1と模擬境界でのLv.3。後から追加した `AUTH-02` はこの実績の対象外。[Offline JSON](https://github.com/0415t/imahima/actions/runs/44941911947/artifacts/14721528922) |
| 必須CI・`backend-db` | SQL 3本成功、全件rollback・完了マーカーあり、cleanup成功 | `DB-GROUP` と `DB-CHAT`。fixture 2本とmigration 2本の適用後、順に検証ブロック3・2・8を確認。[DB JSON](https://github.com/0415t/imahima/actions/runs/44941911947/artifacts/14721424277) |
| 手動・延期したDB | 基準runでは未実行 | `DB-PROFILE`、`DB-TIMER`、`DB-OUTBOX`、`DB-RACE`、`DB-HTTP`、`DB-MIGRATIONS`。実タイマー、通知キュー、並行処理、実HTTP→実DB、全migrationは未評価 |
| 手動・Integration／Device | 基準runでは対象外 | `INT-AUTH`、`INT-CHAT`、`INT-MEMBER`、`INT-END`、`INT-CHAT-PUSH`、`UI-E2E`、`DEVICE-PUSH`。実Auth・Realtime・実機と部分実装の通し経路は未評価 |

- CI証跡は run URL、対象SHA、OS、Node/npm、必須ファイル別の結果とログを参照。ローカルのJSON取得は `OFFLINE_TEST_REPORT` に出力先を指定する。手動は対象SHA、環境、シナリオID、合否と証跡を残す。旧SHAの成功は新SHAに転記しない。
- レポートは開始時と各ファイルの開始・終了時に保存する。全体が `running` のレポートは途中経過で、最終結果は `passed` または `failed`。CIではOffline実行ステップの上限を10分、ジョブ全体を15分とする。
- 合否・前提・モック境界が異なる場合は行を分ける。対象ファイル内の入力バリエーションは、個別に追跡する必要がなければまとめる。
- ケースや実行条件を変えるPRで、管理表と必須ファイル一覧を更新する。skip理由、未検証の範囲、フォローアップ先を記録し、接続文字列や秘密値は証跡に含めない。
- 新機能には機能別マトリクスの行を追加し、テスト追加・変更時に該当セルと対応IDを更新する。CI化時は成功証跡と対象SHAを確認してから状態を変更する。実装済みでも未実行なら未検証とし、新しいコミットで未実行のケースに過去の成功を転記しない。詳細一覧・実行証跡・マトリクスの状態を照合する。

PR #47 implementation-status update: the isolated chat Push integration is implemented; no CI success is inferred for another SHA. PR #56's workflow and local-report/cleanup instructions have been integrated, retaining its historical run/SHA evidence separately from the logout branch's 22-file Offline and six-SQL DB configuration. The dedicated Auth/worker integration and device profiles remain outside these three CI jobs.
