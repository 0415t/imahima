# iOS開発ビルド・実機通知検証手順

確認日: 2026-12-11（JST）。この文書は準備結果と、別途承認後の実行手順です。

## 2026-12-11 更新（PR #98 merge後）

- 最新main `ff61d6e` をiOS専用worktreeへfast-forwardで取り込み済み。Android/Web側の別worktreeとAndroid延長診断ブランチには触れていない。
- iOS用 `IosChatNotificationNavigation` を追加し、共通の `createChatNotificationResponseHandler` を使って通常タップとコールド起動時のチャット遷移を処理する。ログイン・Root navigator・Push登録後の再処理、宛先/セッション/ログアウト境界/グループ所属確認、重複抑止を維持する。既存の終了前通知アクション処理は変更しない。
- EAS development環境の読み取り結果：Supabase URLは開発Refと一致し、公開クライアントキーは存在する。`EXPO_PUBLIC_API_URL`はprivate IPv4のLAN URLのままで開発Railwayとは不一致。`EXPO_PUBLIC_DEV_API_ORIGIN`は未登録。account-scopeに同名の上書きはない。
- iOS worktreeに `.env.local` はない。現在のEAS値と一致しないMetro用変数は作っていない。
- 前回確認したUDID/ad hoc provisioning profile、Distribution Certificate、APNs keyは再利用候補として保持。今回、資格情報は変更していない。現時点でEAS Development Buildは存在せず、Build 8はproduction/App Store distributionなのでDevelopment Buildとして再利用できない。
- iOSビルド設定はダミーの公開クライアント値で検証し、iOS Bundle ID、`expo-notifications`のremote-notification設定、開発Supabase/APIのguardを確認した。実値でのEAS設定整合、Apple署名の再確認、実機配送は未確認。
- EAS Build・設定変更・通知送信は未実施。

最新更新: iPhone登録確認後、既存証明書を再利用したad hoc Profileの作成・EAS登録が完了。

## 作業環境と禁止事項

- Worktree: C:/Users/User/workspace/imahima/.runtime/ios-push-validation
- Branch: feat/ios-development-push-validation
- 作成元: origin/main、17d7b38e91d2c28d3dbeec30841aae0df40a1e14
- 共通PR #98 は `ff61d6e` として取り込み済み。未コミットファイルを他worktreeからコピーしない。
- Android/API/CI Worktree、既存資格情報、Railway/Supabase、本番を変更しない。
- EAS Build、環境変数変更、通知送信、コミット/Push/mergeは未実施。端末登録はユーザーが実施し、その後の承認に基づきad hoc Profileを新規作成した。既存資格情報の削除・再発行は未実施。

## 確認済みの基準

- npm ci成功（963 packages）。ロックファイル変更なし。
- npm test成功: mobile config/runtime 29件 + offline 685件、失敗0件。
- npm run typecheck成功、npm run lint成功。
- npm testログ: .runtime/ios-preparation/npm-test.log（ignore対象）。
- Windows上でSwift/Xcodeコンパイル、実機、DB統合テストは未実施。
- main SHAのGitHub push CI Pipelineはsuccess。これをiOSネイティブコンパイル成功と読み替えない。
- development設定のexpo config評価はダミー公開値で成功。実環境の接続・署名・配送の証明ではない。

## Build 8

- EAS build ID: 633ad12e-27b8-460b-aa64-b7c5df03a4ad
- URL: https://expo.dev/accounts/10t/projects/imahima/builds/633ad12e-27b8-460b-aa64-b7c5df03a4ad
- status FINISHED、profile production、distribution STORE。
- app version 1.0.0、build number 8、SDK 57.0.0。
- source SHA: 34c255e165fc8e60961f439379e041efa99ca7c6。
- 完了: 2026-12-11 06:08 JST。
- EASレスポンスのexpirationDateは2027-01-09。TestFlightや証明書の期限とは区別する。
- TestFlight配信・ログイン画面到達はユーザー報告。開発環境での認証/通知成功は未確認。

## 既存資格情報（EAS表示の読み取り）

- Project: @10t/imahima、projectId 8e009043-58ec-4410-8ade-d3ab89d74eed。
- Bundle ID: com.fit.imahima.app。
- Apple Team: XPM9TN67N7、Individual。
- APNs Push Key: BWNKKTF3FD、同Teamに紐付く既存キーあり。
- Distribution Certificate: 既存登録あり、有効期限表示2027-10-20 15:14:17 UTC。
- Provisioning Profile: H6G5WDCMT6、App Store Configuration、active表示、同有効期限。
- EAS device:list --apple-team-id XPM9TN67N7 --json --non-interactive で有効なiPhone 1台を確認。UDID末尾7A001E。
- ad hoc Profile WSQFJS38RWを新規作成しEASへ登録。active、期限2027-10-20 15:14:17 UTC、対象iPhone（UDID末尾7A001E）が含まれる。App Store Profile H6G5WDCMT6は保持。
- 保存済みAppleセッションでTeam XPM9TN67N7へログイン成功。Appleから既存配布証明書62764PAWGAを取得して再利用し、Profile作成に成功。会員の更新日・契約詳細は未取得。APNsキーはEASの既存紐付けを確認したが、今回の作業はAPNs配送成功の証明ではない。
- APNsキーBWNKKTF3FD、配布証明書（Serial 7EE73E219FD46EEA99B3E5CAF4525CCA）、App Store Profile H6G5WDCMT6は変更後のEAS表示でも維持を確認。新規ad hoc Profileのみ追加。秘密鍵/credentials.jsonの手動ダウンロードなし。App ID capability同期はNo updates。

## development設定と残る接続条件

- eas.json: developmentClient=true、distribution=internal、environment=development。
- profile env: IMAHIMA_APP_ENV=development。expo-dev-clientは既存依存。
- EAS developmentのプロジェクト変数を確認: 開発Supabase URL、公開クライアントキー、API URL、既存Firebaseファイル変数。
- Supabaseはwkghgmjennvlcrnuthtdで正しい。
- 読み取り再確認では `EXPO_PUBLIC_API_URL` はprivate IPv4のLAN URLのまま、`EXPO_PUBLIC_DEV_API_ORIGIN` は未登録。実値は出力していない。
- developmentのアカウントスコープ変数は0件。今回確認した公開設定はプロジェクトスコープ。
- mainの接続ガードは、developmentで明示されたHTTPS originを許可する。現在のEAS値では開発Railwayへ接続しない。
- EASの `EXPO_PUBLIC_API_URL` を開発Railway APIへ、`EXPO_PUBLIC_DEV_API_ORIGIN` を同じHTTPS originへ合わせる必要がある。EAS設定変更には別途承認を得る。
- iOS Worktreeにだけ.env.localを用意し、EASとMetroに同一の公開クライアント設定を使う。元Worktreeの.envやサーバー秘密情報を丸ごとコピーしない。

## ビルド開始前の必須確認

- [x] Android/iOS共通修正がmain `ff61d6e` に取り込まれた。
- [ ] Railway接続ポリシー、端末登録/認証、共通通知応答処理の最終差分を確認した。
- [x] iOS専用のチャット通知タップ/コールド起動処理を追加。コード上の認証・所属確認は実装済みだが、実機確認は未実施。
- [ ] iOS差分のSecurity監査、変更後の必須検証を完了する。
- [ ] 開発EAS/Metroの公開変数が一致し、開発Railway・開発Supabaseを指している。
- [x] 対象iPhoneのUDIDが登録され、ad hoc Profile WSQFJS38RWに含まれている。
- [ ] Apple側で既存APNsキー・証明書・会員状態を確認した。
- [ ] 同Bundle IDのTestFlight版との置き換え方針を確認した。鍵問題の回避目的でアンインストール/データ消去しない。
- [ ] npm test、typecheck、lint、および最終差分に必要なiOSネイティブ検証が成功した。
- [ ] 対象SHAと設定を示し、EAS Build開始の承認を得た。

## 手動操作と配布・インストール

1. Apple DeveloperのCertificates, Identifiers & ProfilesでTeam、対象Bundle IDのPush Notifications、既存APNsキー/証明書を閲覧する。必要な2FAは本人が操作する。更新/失効/再生成しない。
2. 端末登録承認後、iOS Worktreeでeas device:createを実行し、対象Teamを選択する。発行された登録URLを対象iPhoneのSafariで開き、案内に従ってUDIDを登録する。URL/UDID全体を公開しない。
3. eas device:list --apple-team-id XPM9TN67N7でExpo側登録を確認。Expoへの登録だけではApple側登録は完了せず、Profileに初めて含める際にAppleへ登録される。既存ad hoc Profileがあれば対象UDIDと期限を確認。不足するProfileの作成/更新は具体的な操作の承認後に行う。
4. Build開始承認後に限り、iOS Worktreeでeas build --platform ios --profile developmentを実行。既存署名資産を再利用し、予期しない資格情報の更新要求が出たら中断して確認する。
5. 成功したinternal配布のインストールリンクを登録済みiPhoneで開いてインストール。TestFlightでの配布ではない。
6. 必要なら設定 > プライバシーとセキュリティ > デベロッパモードを有効化し、再起動後に確認する。
7. iOS Worktreeの正しい.env.localを選択してnpx expo start --dev-clientを起動。PCとiPhoneを同一の信頼できるLANへ接続し、開発クライアントでMetroのQR/URLを開く。
8. 開発APIがRailwayでもJS配信にはMetro接続が必要。必要なローカルネットワーク/通知許可を操作する。

## 実機検証の順序と合格条件

1. 起動・鍵: 診断画面で鍵/identity状態を確認。未初期化と読み取り失敗を区別し、Secure Enclave鍵生成と署名付き認証/登録を確認。失敗時は固定診断コードを記録し、鍵状態を消去しない。
2. 開発認証: 専用の合成テストアカウントでログイン。開発Supabaseと開発APIへの接続、対象ユーザー/セッション/installationへの登録を照合する。
3. Token: iOS通知許可を与え、既存getExpoPushTokenAsyncとlogoutFlow.saveによる登録を確認。生Tokenをチャット・Issue・追跡ファイルへ出力しない。
4. 許可追加（設定変更承認後）: 現在のPUSH_CONTROLLED_TOKEN_SHA256集合を読み、iOS TokenのSHA-256を追記する。Android分を保持し、更新前後の集合を照合。productionを有効化しない。
5. 送信承認後、既存アプリ/APIの通常フローで新しいテストイベントを作る。チャット、暇ON、暇終了を種類別に検証し、送信ticket/receiptと実機表示を照合する。以前ブロックされたイベントの自動再送を期待しない。
6. 各種類で前景・背景・終了状態・ロック画面を確認。チャット通知の標準タップで対象チャットへ1回だけ遷移することを確認。暇終了は既存の30分延長アクションも確認する。
7. コールド起動では認証・ナビゲータ・端末登録完了後に処理されること、重複タップで重複操作しないことを確認する。
8. ログアウト/アカウント切替後の古い通知で誤遷移・誤操作しないことを確認。許可拒否・権限変更・Token変更を確認し、Token変更時は実際の新Tokenに基づき許可集合を再照合する。
9. ロック中の鍵利用制約とOSの背景実行制約を区別する。サイレント通知の背景実行を配送保証と扱わない。
10. 検証前後でAndroidの許可ハッシュが保持されていることを確認。Android実機を操作する再検証は担当と調整する。

記録項目: ソースSHA、EAS build ID、iOS/端末モデル、profile、環境名、通知種別、アプリ状態、期待/実結果、秘匿化したticket/receipt結果。秘密値・生Token・セッションJWTは記録しない。

## 再開時の判断

端末登録/ad hoc署名資産は過去の読み取り確認で準備済み。共通修正のmain取り込みとiOS側のタップ実装は作業済み。EAS開発API URLの修正、Metro用 `.env.local`、最終検証、Security差分監査、EAS Build開始承認が残る。署名準備成功を開発ビルド/実機通知成功と扱わない。

公式資料:
- https://docs.expo.dev/versions/v57.0.0/
- https://docs.expo.dev/versions/v57.0.0/sdk/notifications/
- https://docs.expo.dev/build/internal-distribution/
- https://docs.expo.dev/develop/development-builds/introduction/

## 2026-12-11 iOS実機Push検証記録

### 実機で確認した結果

- EAS Development Build: `8ff67ce0-1b39-4810-a8c4-f6d944b83248`（iOS / development / internal）。ビルド対象コミットは `2fdad72c1a2a86acb7f3ccf2a67a3f74e643a103`。
- ユーザー報告に基づき、iPhoneへDevelopment Buildをインストールし、Metroへ接続した状態でPush通知の受信を確認。
- チャット通知をタップし、対象チャット画面へ遷移することを確認。
- 開発Railwayのcontrolled-test許可リストにiPhoneのトークンハッシュを追加。既存Android端末の許可は維持した（ユーザー報告）。
- 生Pushトークン、ハッシュ値、セッション情報はこの記録に含めない。

### 未確認・別管理

- 通知受信とチャット遷移は実機で確認済み。前景・背景・終了状態ごとの受信結果、Expo ticket/receipt、APNs側の個別配送結果は記録されていないため未確認。
- 30分延長ボタンの表示・操作に関する残課題は別途維持し、この検証では変更していない。
- この記録は実機結果の追記のみ。iOSソースコード、署名資格情報、本番環境への変更は含まない。
