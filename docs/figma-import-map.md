# Figma取り込み基準

この文書は、Figma「取り込み」ページと実装ファイルの対応、取り込み時の確定事項、後続の差分確認方法を記録する。記載した「予定」ファイルや部品は未作成であり、実装済みを示さない。

## 基準情報

| 項目 | 値 |
|---|---|
| Figmaファイル | [imahima](https://www.figma.com/design/shP8d8Pp23r9VCu647zkLJ/imahima?node-id=94-204) |
| File key | `shP8d8Pp23r9VCu647zkLJ` |
| 対象ページ | 取り込み (`94:204`) |
| 基準コミット | [`db3c78be0cb6e4e16b2b63d392d611abb84bd3ff`](https://github.com/0415t/imahima/commit/db3c78be0cb6e4e16b2b63d392d611abb84bd3ff) |
| Figma確認日 | 2026-12-07（対象Auth Node IDをMCPで再確認。時刻の記録なし） |
| Figmaバージョン | MCPメタデータから取得できず |
| 取り込み状況 | 共通UIはPR #75で統合ブランチにマージ済み。画面取り込みは機能別PRで進行中 |

対象ページの直接の子はUI kit 1件と画面22件。画面番号07は存在しない。Figmaの変数定義・正確なフォント名・実際のPrototype接続は前回事前調査で取得できていない。画面名に付いた遷移ラベルだけを、確定済みの実遷移として扱わない。

## 画面と実装の対応

| Figma画面 | Node ID | 実装ファイル | 状況 |
|---|---:|---|---|
| UI kit | `94:205` | `constants/design-tokens.ts`, `constants/theme.ts`, `components/ui/button.tsx`, `components/ui/text-field.tsx`, `components/ui/switch.tsx`, `components/groups/group-card.tsx`, `components/screen-layout.tsx`, `components/navigation/bottom-navigation.tsx`, `app/(tabs)/_layout.tsx` | PR #75で共通UI実装済み。各機能画面で再利用 |
| 01 ログイン | `94:219` | `app/sign-in.tsx`, `lib/auth.ts`, `lib/auth-form-validation.ts` | PR [#76](https://github.com/0415t/imahima/pull/76) (`f781a3174fd79a6d00324b6ffe4b604dd398d4ad`) 実装済み。既存セッション管理を再利用 |
| 02 新規登録 | `94:240` | `app/sign-in.tsx`, `lib/auth.ts`, `lib/display-name.ts`, `lib/auth-form-validation.ts` | PR [#76](https://github.com/0415t/imahima/pull/76) 実装済み。同画面内モード、1〜30 Unicode code points |
| 03 メール認証待ち | `95:258` | `app/email-confirmation.tsx` | PR [#76](https://github.com/0415t/imahima/pull/76) 実装済み。確認待ち画面 |
| 04 ホーム・暇OFF | `94:265` | `app/(tabs)/home.tsx` | PR [#77](https://github.com/0415t/imahima/pull/77) (`b6f537267da54fe7d50baf427b5063857cd9ed91`) 実装済み。暇ON導線、グループ一覧、読込・空・エラー状態 |
| 05 ホーム・暇ON | `94:284` | `app/(tabs)/home.tsx` | PR [#77](https://github.com/0415t/imahima/pull/77) 実装。OFF切替、残り時間、30分延長 |
| 06 暇タイマー設定 | `94:303` | `app/(tabs)/timer-settings.tsx` | PR [#77](https://github.com/0415t/imahima/pull/77) 実装。30分・1時間・2時間・自動OFFなし |
| 08 グループ一覧 | `94:328` | `app/(tabs)/groups/index.tsx` | PR [#78](https://github.com/0415t/imahima/pull/78), commit `305b71433ee05962e693aecab164df5b56b9eb85`; 既存APIで一覧・人数・暇人数を取得 |
| 09 グループ詳細 | `94:342` | `app/(tabs)/groups/[id].tsx` | PR [#78](https://github.com/0415t/imahima/pull/78); メンバー状態と設定・招待・退出導線 |
| 10 グループ作成 | `94:374` | `app/(tabs)/groups/create.tsx` | PR [#78](https://github.com/0415t/imahima/pull/78); 1〜30 Unicode code points |
| 11 グループ参加 | `94:393` | `app/(tabs)/groups/join.tsx` | PR [#78](https://github.com/0415t/imahima/pull/78); 大文字小文字を保つ招待コード |
| 12 グループ招待 | `94:413` | `app/(tabs)/groups/[id]/invite.tsx` | PR [#78](https://github.com/0415t/imahima/pull/78); 既存コード取得・共有 |
| 13 グループ設定（作成者） | `94:437` | `app/(tabs)/groups/[id]/settings.tsx` | PR [#78](https://github.com/0415t/imahima/pull/78); 作成者のみ名称変更。権限はサーバーで再検証 |
| 13 グループ設定（メンバー） | `95:378` | `app/(tabs)/groups/[id]/settings.tsx` | PR [#78](https://github.com/0415t/imahima/pull/78); 一般メンバーは退出操作のみ |
| 13 グループ退出確認 | `95:399` | `app/(tabs)/groups/[id]/leave.tsx` | PR [#78](https://github.com/0415t/imahima/pull/78); 確認後に既存退出APIを呼び出す |
| 14 グループチャット | `94:457` | `app/(tabs)/groups/[id]/chat.tsx` | PR [#79](https://github.com/0415t/imahima/pull/79), commit `7d3ab8d16e28c31cd8c3edda5445d6470d0d49bf`; 既存APIを再利用 |
| 14 グループチャット・Web | `95:305` | `app/(tabs)/groups/[id]/chat.tsx` | PR [#79](https://github.com/0415t/imahima/pull/79); 同一画面でPC幅のレイアウトに調整 |
| 14 メッセージ削除確認 | `95:349` | `app/(tabs)/groups/[id]/chat.tsx` | PR [#79](https://github.com/0415t/imahima/pull/79); 本人のメッセージを確認後に削除 |
| 14 メッセージ削除確認・Web | `95:361` | `app/(tabs)/groups/[id]/chat.tsx` | PR [#79](https://github.com/0415t/imahima/pull/79); 同じ削除確認モーダルをWebで表示 |
| 15 マイページ | `94:494` | `app/(tabs)/account.tsx` | PR [#80](https://github.com/0415t/imahima/pull/80), commit `ff29e3c44f978a79184c38d8dacfe754d7d176d8`; プロフィール、参加グループ数、暇状態、設定導線 |
| 16 プロフィール編集 | `94:524` | `app/(tabs)/account/profile.tsx`, `lib/display-name.ts` | PR [#80](https://github.com/0415t/imahima/pull/80); 既存の1〜30 Unicode code points検証を再利用 |
| 17 設定 | `94:547` | `app/(tabs)/account/settings.tsx` | PR [#80](https://github.com/0415t/imahima/pull/80); 既存API経由で3種類の通知設定を更新 |
| 18 ログアウト確認 | `94:586` | `app/(tabs)/account/settings.tsx`, `lib/logout.ts` | PR [#80](https://github.com/0415t/imahima/pull/80); 確認後に既存logoutFlowを呼び出す |

画面パスはExpo Routerの実装に合わせて確定済み。機能ブランチ上の変更は各PRの順序で取り込む。

## 共通コンポーネント対応

| Figma要素 | 対応先 | 状況 |
|---|---|---|
| 色・文字・余白・角丸 | `constants/design-tokens.ts`, `constants/theme.ts`, `components/themed-text.tsx` | PR #75で実装済み。日本語フォントはOS標準フォールバック |
| アイコン | `assets/figma/ui-kit/nav-*.svg` と既存 `components/ui/icon-symbol*.tsx` | PR #75でUI kitのナビSVGを取得し、共通ナビから使用 |
| Primary / Secondary / Outline / Dangerボタン | `components/ui/button.tsx` | PR #75で実装済み |
| 入力欄 | `components/ui/text-field.tsx` | 共通UI実装済み。認証画面へ接続済み |
| On/Offスイッチ | `components/ui/switch.tsx`, `assets/figma/ui-kit/switch-*.svg` | PR #75で実装済み。FigmaのON/OFF SVGを使用 |
| グループカード | `components/groups/group-card.tsx` | PR #75で共通部品を実装。PR #78の一覧・ホームで既存APIデータに接続 |
| ヘッダー・画面枠・タブナビゲーション | `components/screen-layout.tsx`, `components/navigation/bottom-navigation.tsx`, `app/(tabs)/_layout.tsx` | PR #75で実装済み。既存の認証ガードを維持 |
| ローディング・エラー・空データ | 画面ごとの既存状態を活用し、必要な共通表示を `components/ui/*` に追加 | 画面単位の基礎あり。共通部品は未実装 |
| 確認ダイアログ | `app/(tabs)/groups/[id]/leave.tsx`, `app/(tabs)/groups/[id]/chat.tsx`, `app/(tabs)/account/settings.tsx` | 機能画面内の共通トークンとボタンで実装。汎用ダイアログ部品は未作成 |
| チャットレイアウト・メッセージ・入力欄 | `app/(tabs)/groups/[id]/chat.tsx`, `lib/chat-api.ts`, `lib/chat-state.ts` | `feat/figma-chat` 実装。PC用レイアウトも同じ画面内で対応 |

UI kitの注記は8px間隔、16px角丸、390×844を基準とする。UI kit node `94:205` の再確認で、主色 `#16775a`、補助色 `#e3f5e9`、文字色 `#203d36`、補助文字色 `#6b7c76`、枠線 `#dfe7df`、危険色 `#b84949` / `#fff0ee`、ボタン高さ52px、入力欄高さ54px、グループカード高さ94px、スイッチ48×28pxを確認した。FigmaのフォントはNoto Sans JP表記だが、アプリにはフォント資産がないためOS標準フォントを使う。

## 確定済みの取り込み方針

1. 共通UI・デザイン基盤を整えてから、画面を基準に機能単位で実装する。
2. デザインの基準はFigma。色・文字・アイコン・余白・構成を合わせ、ローディング・エラー・空状態も実装する。大きなデザイン・仕様変更は事前に確認する。
3. React Native / ExpoでWeb・iOS・Androidのコードを共通化する。PCでも原則同じレイアウトとし、チャット等だけ必要に応じてPC向けに調整する。
4. 既存部品を再利用し、複数画面で使う要素を共通化する。過剰な抽象化は避ける。
5. 機能ごとにUI・既存API接続・テストを完了する。認証、セッション、APIクライアント、バックエンドを再利用し、開発DBと本番DBを分離する。本番DBを開発テストに使わない。
6. `main` から `feat/figma-integration` を作り、機能ブランチは統合ブランチを基点にする。各機能PR・レビュー・CI後に統合し、全機能と統合テスト完了後にmainへの最終PRを作る。開発途中のUIを本番へ出さない。
7. Figmaファイル/ページ/Node ID、画面・部品と実装ファイル、確認日・取得可能なバージョン、取り込み状況、コミット/PRをこのMarkdownで管理する。自動同期ツールは作らず、変更されたNodeだけを確認して対応する行を更新する。

### Issue #72との接続ルール

- グループ表示数はAPIの `member_count` / `free_count` を使う。自由状態の期限なし・期限切れはバックエンド仕様に従う。
- グループ名作成は1〜30 Unicode code points。Figmaの「1〜30文字」はこの単位で数える。
- 名前変更は作成者かつ現メンバーだけに許可する。招待画面は現メンバーが既存コードを確認する。再発行・期限機能を追加しない。
- プロフィール名は1〜30 Unicode code pointsに統一する。Figmaの20文字表記は実装時に修正する。
- 通知設定は `member_free`, `chat_message`, `free_end` に対応し、未設定時のAPI既定値はON。ユーザー設定スイッチを本番ワーカーの起動設定と混同しない。
- 認証中のチャットAPI・表示名更新・ログアウトは既存のセッション保護と本人認可を再利用する。通知からの直接チャット遷移は追加しない。

## 今後の差分取り込み

1. Figmaで対象ページのバージョンと変更された画面/コンポーネントNode IDを確認する。
2. 上の対応表でNode IDに対応する画面・部品だけを既存実装と比較する。プロトタイプ接続やデータ意味が変わる場合はIssue #72等の仕様を先に確認する。
3. 変更したUI、必要なAPI接続、状態表示、回帰テストを機能ブランチで更新する。
4. 対応表の実装状況・確認日・Figmaバージョン・PR/コミットを更新し、PRとCIのレビュー記録を残す。

独自の自動同期や差分管理システムは作らない。
