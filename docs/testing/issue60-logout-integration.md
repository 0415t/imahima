# Issue #60 ログアウト残存統合検証（2026-11-30）

## 対象と判定範囲

対象mainは `488457b74a0e0e64f630fbd220efe1a13020c04d`（PR #58マージ後）。
検証開始時は `056781cfd986e0c8b88e9d32448468ded58585ca` だったが、作業中にmainが更新されたため、
新しい隔離作業ツリーを作り直し、専用試験と関連回帰を再実行した。
製品コード・migration・CI設定は変更せず、テスト差分だけを加えた。コミット・Push・Issue更新は行わない。

環境はWindows x64、Node 24.15.0、npm 11.12.1、ローカルDocker Desktop Linux Engine。
既存node_modulesをjunctionで参照し、クリーンなnpm ciは行っていない。
各統合試験は独立したUUID・内部Dockerネットワーク・使い捨てPG17/GoTrue/PostgRESTを使用する。
台帳全40本を各環境へ適用し、Express・専用DBログイン・本物のRPCを通す。
外部Expo HTTPは既存guardで模擬し、共有DB・本番Push・実端末は使わない。

## 実行入口

各selectorは他のselectorを設定せず、別プロセスで実行する。

```powershell
$env:IMAHIMA_ENROLLMENT_RACE_ONLY = '1'
try { npm run test:login } finally { Remove-Item Env:IMAHIMA_ENROLLMENT_RACE_ONLY }

$env:IMAHIMA_WORKER_FAULTS_ONLY = '1'
try { node --test --test-reporter=tap tests/test-chat-push-integration.mjs }
finally { Remove-Item Env:IMAHIMA_WORKER_FAULTS_ONLY }

$env:IMAHIMA_CURRENT_LOGOUT_WORKER_FAULTS_ONLY = '1'
try { node --test --test-reporter=tap tests/test-chat-push-integration.mjs }
finally { Remove-Item Env:IMAHIMA_CURRENT_LOGOUT_WORKER_FAULTS_ONLY }
```

署名付き競合の実際の採取コマンドは `node --import tsx --test --test-reporter=tap tests/test-device-verifier-integration.mjs`。
通常回帰はselectorなしの `node --test --test-reporter=tap tests/test-chat-push-integration.mjs`。
関連回帰は `node --import tsx --test --test-reporter=tap` に
`tests/test-logout.ts tests/test-push-notification-service.ts tests/test-server-composition.ts tests/test-worker-barrier.ts` を渡した。

## 追加した現行方式の試験

既存の歴史的confirmプロファイルは独立して保持した。
新selectorでは `tests/helpers/current-logout-worker.mjs` が製品の `createManagedLogout`、
署名検証router、通常ackのみ有効なrecovery routerを使用する。
P-256鍵はNodeテスト鍵、ローカル保存は専用一時ディレクトリのファイル、ローカルAuth整理はスコープを照合するテストアダプター。
ネイティブ鍵・OSストレージ・Auth SDKの端末永続化を実機で検証したという意味ではない。

3種類の実ワーカーごとに、以下を確認する。

- DBで許可成功後に応答だけを失わせ、failedと模擬送信0件を確認する。
- 再試行ワーカーを送信許可直前で保持し、leaseを期限切れにする。
- ログアウト要求をファイル保存し、状態機械を再構築してから、署名付きbegin、実Authのlocal失効204、
  ローカル整理、通知cutoff、署名付きackの順に実行する。confirm/discover呼出しは失敗にする。
- 実Authセッション削除、Pushフェンス、client-cleanup ack、ジャーナル削除を確認する。
  歴史的Auth確認カラムがNULLのままであることも確認する。
- 同じinstallation・鍵で別アカウントを署名付き登録し、世代が変わることを確認する。
- 旧ワーカーの本物の要求timeoutとfailedを待ち、送信0件・旧leaseの不許可を確認する。
  retryのbackoff時刻だけを隔離fixtureで到来済みにし、新ワーカーが別leaseを取得する。
- 旧leaseによるRPCと旧ワーカーの送信が拒否されることを確認する。
- 旧アカウントの有効な2端末だけへ各1件配送し、旧端末・新アカウント宛ては0件とする。
  新アカウントの登録行は全列snapshotの完全一致で保持を確認する。

最初の登録時刻を20分前にするfixtureは終了前通知の世代境界条件を成立させるためのもの。
処理中の通知の受信者・本文・送信許可・アカウント切替結果は模擬しない。

## 結果

ログ・SHA・テスト差分のhashは `.runtime/issue60/report.json` に保持する。
過去SHAの結果や途中失敗を最新mainの成功として転記しない。

| 実行 | 成功 | 失敗/取消/skip/TODO | TAP |
| --- | ---: | --- | --- |
| 初回鍵登録競合 | 1 | 全て0 | `enrollment-latest.tap` |
| 既存の歴史的障害プロファイル（単独実行） | 4（3ケース＋親） | 全て0 | `worker-historical-final.tap` |
| 現行通常ログアウトを通す3ワーカー | 4（3ケース＋親） | 全て0 | `worker-current-latest.tap` |
| 通常ワーカー統合 | 15（14ケース＋親） | 全て0 | `worker-normal-latest.tap` |
| 関連4ファイルの既存回帰 | 73 | 全て0 | `related-regression.tap` |

現行方式の3ケースすべてで要求保存から署名付きackまでの順序をログに出し、confirm呼出し0を確認した。
通常統合では終了前・暇ON・チャットそれぞれ103件、unique 103件、欠落・重複0を確認した。
変更テスト2ファイルのESLint、構文検査、`git diff --check` は成功。
専用試験は手動ローカル実行であり、GitHub Actionsを起動・更新していない。

## 途中失敗と対処

- 旧mainの追加試験01/02はWindowsでの動的TS読み込みに失敗した。
  namespace付き `tsImport` やESMのみのregisterを止め、既存tsxの通常loaderをテスト内で使用した。
- 追加試験03の503はテスト用DBログイン名が製品verifierの固定ログイン名チェックに一致しないため。
  隔離fixtureのログイン名・権限を既存の製品契約に合わせた。製品のチェックは変更していない。
- 旧mainの追加試験04は暇ONのlease再取得待機で失敗。診断用05はコードの機能変更なしで4件成功した。
  最新mainでの歴史的プロファイル並列実行でも同じ待機失敗が発生し、
  DBは `status=failed, attempts=2, lease_expires_at=NULL`、新ワーカーは未取得だった。
  旧ワーカーの実要求timeoutが完了処理でbackoffを設定するため、再取得前にfailedへ変わると、
  一度だけ起動した新ワーカーは再試行時刻前に空振りする。60秒pollと15秒のテスト待機はこの状態を扱っていなかった。
- 現行方式の追加試験は旧ワーカーの本物のtimeout完了を観測してから、隔離fixtureでbackoff時刻だけを到来済みにする。
  deadlineを延長・無効化せず、旧lease拒否・送信0件・新登録全列不変などのassertを維持した。
  歴史的プロファイルの元の競合assertも別入口のまま残した。

失敗ログも全て保持し、途中失敗を成功へ上書きしない。
旧mainの結果は `.runtime/issue60/previous-main/`、最新mainの並列失敗は `worker-historical-latest.tap`。
歴史的プロファイルは他の統合スイートと並列にしない単独再実行で4件成功した。
並列負荷下での歴史的プロファイルの待機競合は残るテスト上の制約であり、失敗した実行は失敗のまま記録した。
現行方式の追加プロファイルは通常統合との並列実行でも4件成功した。

## 完了判定とcleanup

1. 初回鍵登録とログアウト競合：合格。登録未確定時の拒否、同じ鍵での再試行、不要世代なしを確認。
2. 3ワーカーの送信許可応答障害：合格。実RPC成功後の応答消失でも通知0件、failedを確認。
3. 3ワーカーのlease再取得とアカウント切替：現行方式で合格。
   旧lease拒否・新アカウントへの旧通知0件・旧アカウントの有効別端末への配送・新登録全列保持を確認。

全14実行UUID（旧main・途中失敗を含む）について、Dockerのlabelを限定した読み取り監査で
コンテナ0・ネットワーク0を確認した。現行fixtureのHTTP server・専用pool・一時保存ファイルも削除成功。
元の未追跡ログ4本は実行前後のSHA-256が一致した。
`report.json` はUTF-16のPowerShell TAPも読み分け、最終5実行の件数・失敗/取消/skip/TODO全て0を検査し、
途中失敗も別レコードとして保存する。最終mainのGitHub API再確認も同じ `488457b`。

この3項目について追加の製品実装は不要。テスト・記録の差分は専用worktreeに未コミットで保持する。
mainそのものに今回の追加テストがコミット済みである、あるいは追加プロファイルがCI登録済みであるとは扱わない。

## 制約と共有DB適用

この検証はバックエンドの隔離統合であり、Issue #50のネイティブビルド・実機鍵・実Push到達とは別。
共有DBの現存スキーマ・権限・適用履歴・バックアップは調べていない。
DB適用には別途監査・適用順序確認・承認が必要であり、この結果だけで適用を許可しない。
productionのPush拒否、配送中の外部要求を取り消せないこと、JWTの一般的な有効期限、
鍵/JWT消失や特殊復旧の既知制約は変更しない。
