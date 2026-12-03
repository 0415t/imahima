# Railway IP判定の一時監査

実装済みでも本番試験・設定・デプロイの承認を意味しない。
favicon、DB、Auth、既存秘密情報、元41本・初回チェックポイントは変更しない。

## 前提と安全境界

- 1レプリカ。TCP Proxyなど別の入口がなく、同じ環境内のサービスはすべて信頼できること。
- 内部通信からは転送ヘッダーを偽装できる。今回の検査は内部呼出元をエッジとして認証するものではない。
- Wi-Fi回線Aとモバイル回線Bを使う。VPN/プロキシを外し、異なるIP/IPv6 /64であること。
- Railway HTTPログのsrcIpなどから想定IPを確認する。ログだけでアプリ受信値の上書きを合格にしない。
- IP・秘密値・比較タグはCLI出力に残さない。トランスクリプト、verbose、リクエスト全文の記録は使わない。
- アプリの追加ログは作らない。ただしRailwayの既存HTTPログにはIPなどが記録される。

## 一時設定（後工程で操作者が設定）

| 変数 | 内容 |
| --- | --- |
| IP_AUDIT_ENABLED | `true` |
| IP_AUDIT_TOKEN | 今回だけの独立した32バイト乱数、小文字hex64文字。既存秘密値は流用しない |
| IP_AUDIT_NOT_BEFORE | 固定の開始UTC日時。形式 `YYYY-MM-DDTHH:mm:ss.sssZ` |
| IP_AUDIT_EXPIRES_AT | 固定の失効UTC日時。開始から最大30分 |

開始を準備時刻の10～15分後に置き、デプロイ待ちを見込む。日時を起動時に再計算しない。
デプロイが遅れると試験可能時間が短くなる。期限切れ後は再起動でも404。
延長が必要なら別途承認された試験枠の絶対日時を明示設定する。自動延長しない。

`POST /api/_ip-audit`は専用ヘッダー`X-Imahima-Audit-Token`、期限、メソッド/パス、
Originなし、公開Hostを検査。認証前は本文解析せず404、認証後も本文1KB・起動あたり128回に制限。
no-store、CORS許可なし。URL・クエリ・User-Agent・CLI引数にトークン/IPを入れない。
受信値は想定IP/偽装値との一致、rawHeaders上の出現数、IP形式だけ返す。
HMACタグは起動ごとのランダム鍵で生成し、クライアントのメモリ内比較にのみ使う。

RailwayはTLSをエッジで終端する。Expressのreq.secureがfalseでも異常とは判定しない。
トークン認証後、Host完全一致と単一の`X-Forwarded-Proto: https`を整合性確認する。
これらは内部からも偽装可能で、エッジ認証の代用ではない。trust proxyはfalseを維持。
CLIは固定HTTPS originの証明書/ホスト名を検証。環境プロキシとredirectは使用しない。

## ローカル検証ゲート

```powershell
node --import tsx --test --test-concurrency=1 tests/test-ip-audit.ts tests/test-web-deployment.ts
npm run typecheck
```

実際のlogoutRecoveryRouterに接続すると失敗するDBオブジェクトを渡し、
不正keyVersionで400/429境界と解除を確認し、DB connect/queryと既存認証の呼出しが0件と検証する。
関連テストが成功するまで本番レート試験を行わない。

## 本番試験の順番（まだ実行しない）

1. TRUST_RAILWAY_EDGE_IPを無効のまま、承認された工程で一時機能をデプロイする。
2. 専用PowerShellで次を入力する。実値をコマンドに直接記載しない。

```powershell
$value = Read-Host '今回のIP_AUDIT_TOKEN' -AsSecureString
$env:IP_AUDIT_TOKEN = [System.Net.NetworkCredential]::new('', $value).Password
$value.Dispose()
$value = Read-Host '回線Aの想定IP' -AsSecureString
$env:IP_AUDIT_EXPECTED_IP_A = [System.Net.NetworkCredential]::new('', $value).Password
$value.Dispose()
$value = Read-Host '回線Bの想定IP' -AsSecureString
$env:IP_AUDIT_EXPECTED_IP_B = [System.Net.NetworkCredential]::new('', $value).Password
$value.Dispose()
Remove-Variable value
```

3. 回線Aで開始し、プロンプト後に同じ端末を回線Bへ切り替える。各コマンドの前にAへ戻す。

```powershell
node scripts/verify-railway-ip.mjs observe 4 off h1
node scripts/verify-railway-ip.mjs observe 4 off h2
```

IPv6利用可能なら想定IPを両回線のIPv6へ入れ直し、familyを6にして実施。
HTTP/2では仕様上ヘッダー名が小文字になる。大小文字のwire上の試験はHTTP/1.1で行う。
通常・偽IPv4/IPv6・大小文字・重複・カンマ区切り・不正値・他転送ヘッダー/CF-Connecting-IPを試す。
合格: Expressへ届く各リクエストのX-Real-IPは単一の有効IP、想定IPに一致し偽装値には不一致。
同一回線は同じ候補タグ、別回線は別タグ。同じ起動インスタンスで比較できなければ判定保留。
入口の400/403/431はedgeRefusalsとして分離し、上書き実証には数えない。
この場合CLIはstatus=incomplete、終了コード2とする。passedと取り違えず有効化判断を保留する。
拒否ケースや未実施の通信方式は未確認として記録し、必要に応じRailwayへ確認する。

4. 公開経路と信頼境界の合格後だけ、別承認工程でTRUST_RAILWAY_EDGE_IP=trueを設定する。
   observeをonで再実施し、実際の採用IPも候補IP・想定IPと一致することを確認する。
5. 無人の検証時間帯で次を直列実行する。各開始前に回線Aへ戻す。

```powershell
node scripts/verify-railway-ip.mjs pair 4 on h1
node scripts/verify-railway-ip.mjs source 4 on h1
```

両試験とも開始前に65秒待機し、60秒窓の残りが45秒以上になるまで待つ。
pair: 同一installationで30回400→31回目429。source: 毎回異なるinstallationで60回400→61回目429。
制限後に偽装ヘッダーを付けても429。直ちに回線Bへ切り替え同じ窓で400を確認。
回線Aへ戻して65秒待ち、同じインスタンスで400へ復帰することを確認する。
窓・インスタンス・送信元が変わる、他の利用が混じる、切替が遅れた場合は判定保留。
再試行も最初から静穏期間を取る。並行実行しない。カウンターをリセットする裏口は作らない。

使用APIは `/api/device-recovery/recovery/challenge`。
有効なランダムinstallationIdと`keyVersion: "invalid"`だけで、制限消費後の入力検証で停止する。
DB・Auth・installation登録には到達しないが、実メモリ制限を消費するため同じNATの利用者に影響する。
新規登録の有効化は不要。グループ作成/参加はDBカウンターを書くので本番では呼ばない。
この結果をグループDB制限まで本番実証済みとはしない。

## 終了・撤去・失敗時

```powershell
Remove-Item Env:IP_AUDIT_TOKEN,Env:IP_AUDIT_EXPECTED_IP_A,Env:IP_AUDIT_EXPECTED_IP_B -ErrorAction SilentlyContinue
```

- 失敗時はTRUST_RAILWAY_EDGE_IPを無効へ戻し、一時機能も停止して調査。
- 成功後も一時ルート/クライアントとapp/index/configの組み込み、4つのIP_AUDIT設定を削除してデプロイ。
- 撤去後は旧トークン付きPOST/GETとも404、紹介ページ・ログイン・/api/healthの正常応答を確認。
- 恒久的なIP判定/DB未到達の回帰テストを残し、一時API専用テストと台帳登録を整理する。
- 既存DB資格情報や証明書は維持。IP/トークンを含まない条件・結果・未確認項目だけ記録する。
