import type {} from 'expo/types';

import type { CSSProperties } from 'react';

import { DesignTokens } from '@/constants/design-tokens';
import type { EntryAuth } from '@/lib/entry-auth';

import styles from './portfolio.module.css';

type Props = {
  entry: Pick<EntryAuth, 'destination' | 'retry' | 'message' | 'retryHint'>;
  onOpenApp: () => void;
};

const theme = {
  '--portfolio-primary': DesignTokens.colors.primary,
  '--portfolio-secondary': DesignTokens.colors.secondary,
  '--portfolio-text': DesignTokens.colors.text,
  '--portfolio-muted': DesignTokens.colors.muted,
  '--portfolio-border': DesignTokens.colors.border,
  '--portfolio-surface': DesignTokens.colors.surface,
  '--portfolio-radius': `${DesignTokens.radii.card}px`,
} as CSSProperties;

const features = [
  { number: '01', name: 'SHARE YOUR NOW', title: '仲間の「いま」が分かる。', description: '招待コードで友人とグループを作り、メンバーの暇状態を確認。遊びやご飯に誘うきっかけにできます。', image: 'group', alt: 'いつものメンバーのうち、あおいとはるが「いま暇」と表示されたWeb版グループ詳細画面' },
  { number: '02', name: 'SET YOUR TIME', title: '暇な時間に、ちょうどよく。', description: '自動OFFタイマーで、暇状態の切り忘れによる誘いの行き違いを防ぎます。任意の時間設定と、30分の延長に対応しています。', image: 'timer', alt: '30分・1時間・2時間・自動OFFなし・任意の時間を選べるWeb版タイマー設定画面' },
  { number: '03', name: 'START A CONVERSATION', title: '暇OFFでも、会話に参加できる。', description: 'グループ内で遊びやご飯を相談。暇状態がOFFでもチャットを閲覧・送信でき、後から合流したい人も会話に参加できます。', image: 'chat', alt: '架空のメンバーがカフェの待ち合わせを相談しているWeb版グループチャット画面' },
];

const engineering = [
  { number: '01', title: '暇状態更新の整合性・排他制御', body: '暇状態の切り替えと延長が重なる場合に備え、画面間で操作ロックを共有。DBでは行ロック取得後に状態と期限を確認し、有効な暇ON中の再ONでは既存の終了時刻を維持します。', tags: ['排他制御', 'PostgreSQL'] },
  { number: '02', title: 'チャットの再送対策・非同期処理', body: '通信失敗後も、同じ送信の再試行には同じ送信IDを使い、DBで重複登録を制御。画面移動やログアウト後は、古いリクエストの結果を表示に反映しないよう管理しています。', tags: ['送信ID', '非同期処理'] },
  { number: '03', title: '共通UI・コンポーネント設計', body: 'ボタン・入力欄・グループカードを共通部品にし、色・余白・角丸をデザイントークンで管理。ボタンの読み込み中・操作不可の表示も共通化し、各画面で再利用しています。', tags: ['デザイントークン', '共通UI'] },
  { number: '04', title: 'CI・自動テストによる品質管理', body: 'GitHub Actionsで型検査・Lint・テスト・Webビルドを実行する構成です。認証・DBを伴う検証は隔離環境のジョブに分け、Webビルドではダミーのサーバー用秘密情報が成果物へ混入していないかも検査します。', tags: ['GitHub Actions', '隔離テスト'] },
  { number: '05', title: '開発環境と本番環境の設定分離', body: 'ネイティブビルドでは開発用・本番用の接続先を分け、EASプロファイルとの組み合わせを検証。起動時にもビルド設定とアプリ内の接続設定を照合し、不一致なら接続を開始しない構成です。', tags: ['EAS', '接続先検証'] },
  { number: '06', title: '認証・認可・RLSによるアクセス制御', body: 'APIで認証済みユーザーとグループ所属を確認し、DB関数でも所属を再確認。クライアントのプロフィール閲覧はRLSで本人または有効な共通グループのメンバーに制限し、本人が直接変更できる項目も絞る構成です。', tags: ['Supabase Auth', 'RLS'] },
];

// Presentation only: keep internal configuration and diagnostic details off the public page.
function publicEntryMessage(message: string) {
  switch (message) {
    case 'ログイン状態を確認中です。': return 'ログイン状態を確認しています。';
    case 'ログイン状態を確認できませんでした。': return 'ログイン状態を確認できませんでした。もう一度お試しください。';
    case 'ログアウト処理中です。': return 'ログアウトしています。しばらくお待ちください。';
    case 'ログアウトを完了できませんでした。': return 'ログアウトを完了できませんでした。もう一度お試しください。';
    default: return '現在、Webアプリに接続できません。';
  }
}

function Arrow() {
  return <span aria-hidden="true">↗</span>;
}

function GitHubLink({ quiet = false }: { quiet?: boolean }) {
  return <a className={quiet ? styles.footerLink : styles.secondaryButton} href="https://github.com/0415t/imahima" target="_blank" rel="noopener noreferrer" aria-label="GitHubを見る（別タブで開きます）">GitHubを見る <Arrow /></a>;
}

function AppButton({ entry, onOpenApp, compact = false }: Props & { compact?: boolean }) {
  return <button type="button" className={`${styles.primaryButton} ${compact ? styles.compactButton : ''}`} disabled={!entry.destination && !entry.retry} onClick={onOpenApp} aria-describedby={entry.message ? 'portfolio-entry-status' : undefined} title={entry.retry ? '接続を再確認します' : undefined}>
    {entry.retry ? '接続を再確認する' : 'Webアプリを使う'} <Arrow />
  </button>;
}

export function PortfolioPage({ entry, onOpenApp }: Props) {
  return <div className={styles.page} style={theme} data-portfolio-page>
    <a className={styles.skipLink} href="#portfolio-main">本文へ移動</a>
    <header className={styles.header}>
      <div className={styles.headerInner}>
        <a href="#portfolio-main" className={styles.brand} aria-label="imahima トップ"><span className={styles.brandMark} aria-hidden="true">i<span /></span>imahima<span className={styles.brandCaption}>TEAM PROJECT</span></a>
        <nav className={styles.navigation} aria-label="ページ内ナビゲーション"><a href="#portfolio-features">主な機能</a><a href="#portfolio-technology">使用技術</a><a href="#portfolio-engineering">開発の工夫</a></nav>
        <AppButton entry={entry} onOpenApp={onOpenApp} compact />
      </div>
    </header>

    <main id="portfolio-main">
      <section className={`${styles.container} ${styles.hero}`} aria-labelledby="portfolio-title">
        <div className={styles.heroCopy}>
          <p className={styles.eyebrow}><span className={styles.liveDot} /> CONNECT THROUGH YOUR FREE TIME</p>
          <h1 id="portfolio-title">ひまな時間を、<br />誰かと<span className={styles.highlight}>つながる</span><br className={styles.desktopBreak} />時間に。</h1>
          <p className={styles.heroDescription}>友人同士で『いま暇』を共有し、気軽に誘い合えるきっかけをつくるアプリ。</p>
          <div className={styles.actions}><AppButton entry={entry} onOpenApp={onOpenApp} /><GitHubLink /></div>
          {entry.message ? <p id="portfolio-entry-status" className={styles.entryStatus} role="status">{publicEntryMessage(entry.message)}</p> : null}
          <p className={styles.teamCredit}>チキン南蛮風ライス組 <span>によるチーム制作</span></p>
        </div>
        <div className={styles.heroVisual}>
          <div className={styles.heroCircle} aria-hidden="true" />
          <div className={styles.visualLabel}><span className={styles.liveDot} /> その「暇」が、会うきっかけに。</div>
          <figure className={styles.heroPhone}><img src="/portfolio/home.png" width="390" height="844" alt="暇状態がONで、残り時間と参加中グループが表示されたWeb版ホーム画面" fetchPriority="high" /><figcaption className={styles.screenReader}>Web版の実画面。表示データはデモ用です。</figcaption></figure>
          <div className={styles.visualNote}><span aria-hidden="true">↳</span> 予定を合わせる、その前に。</div>
        </div>
      </section>

      <section id="portfolio-awards" className={styles.awards} aria-labelledby="portfolio-awards-title">
        <div className={`${styles.container} ${styles.awardInner}`}>
          <div className={styles.awardHeading}>
            <p className={styles.eyebrow}>AWARDS</p>
            <h2 id="portfolio-awards-title">受賞実績</h2>
            <p className={styles.awardDate}><time dateTime="2026-12-12">2026年12月12日</time> 受賞</p>
          </div>
          <div className={styles.awardBody}>
            <span className={styles.awardType}>企業賞</span>
            <h3>人が活きるカタチで賞</h3>
            <p className={styles.bodyCopy}>九州アプリチャレンジキャラバン2026にて、株式会社ワールドインテックより『人が活きるカタチで賞』（企業賞）を受賞しました。</p>
            <a className={`${styles.secondaryButton} ${styles.awardLink}`} href="https://www.challecara.org/contest2026" target="_blank" rel="noopener noreferrer" aria-label="公式サイトで受賞結果を見る（別タブで開きます）">公式サイトで受賞結果を見る <Arrow /></a>
          </div>
        </div>
      </section>

      <div className={styles.conceptBand}><div className={`${styles.container} ${styles.conceptInner}`}><p className={styles.eyebrow}>THE IDEA</p><p className={styles.conceptTitle}>「誘う」「待つ」「断る」を、<br className={styles.mobileBreak} />もっと気軽に。</p><div className={styles.conceptBody}><p>友人を誘いたくても、相手の状況が分からず、ためらってしまうことがあります。</p><p>imahimaでは、単なる空き時間ではなく、「時間の余裕」と「交流したい気持ち」を共有することで、誘う側と誘われる側の負担を減らすことを目指しました。</p></div></div></div>

      <section id="portfolio-features" className={`${styles.container} ${styles.section}`} aria-labelledby="portfolio-features-title">
        <div className={styles.sectionHeading}><div><p className={styles.eyebrow}>FEATURES</p><h2 id="portfolio-features-title">「いま暇」から、次の約束へ。</h2></div><p className={styles.sectionNote}>主な機能とWeb版の実画面<br />表示データはすべてデモ用です。</p></div>
        <div className={styles.featureGrid}>{features.map(feature => <article className={styles.feature} key={feature.number}>
          <div className={styles.featureVisual}><span className={styles.featureNumber}>{feature.number}</span><img src={`/portfolio/${feature.image}.png`} width="390" height="844" alt={feature.alt} loading="lazy" decoding="async" /></div>
          <p className={styles.featureEyebrow}>{feature.name}</p><h3>{feature.title}</h3><p className={styles.bodyCopy}>{feature.description}</p>
        </article>)}</div>
      </section>

      <section id="portfolio-technology" className={styles.technologySection} aria-labelledby="portfolio-technology-title"><div className={`${styles.container} ${styles.section}`}>
        <div className={styles.sectionHeading}><div><p className={styles.eyebrow}>TECHNOLOGY</p><h2 id="portfolio-technology-title">使用技術・システム構成</h2></div><p className={styles.sectionNote}>画面からAPI・データベースまで。<br />役割を分けて、ひとつの体験に。</p></div>
        <div className={styles.architecture} aria-label="Web・モバイルからExpress APIを通じてデータベースへ接続。認証と本人プロフィールの取得はSupabaseに直接接続します。">
          <div className={styles.architectureNode}><span className={styles.nodeLabel}>CLIENT</span><h3>Web・モバイル</h3><p>React Native / Expo</p><p>TypeScript / Expo Router</p></div>
          <div className={styles.connector} aria-hidden="true"><span>API</span><span>→</span></div>
          <div className={styles.architectureNode}><span className={styles.nodeLabel}>SERVER</span><h3>APIサーバー</h3><p>Node.js / Express</p><p>TypeScript</p></div>
          <div className={styles.connector} aria-hidden="true"><span>DB</span><span>→</span></div>
          <div className={styles.architectureNode}><span className={styles.nodeLabel}>AUTH & DATABASE</span><h3>Supabase</h3><p>Supabase Auth</p><p>PostgreSQL</p></div>
        </div>
        <p className={styles.architectureNote}><span aria-hidden="true">↳</span> 認証・本人プロフィール取得は、クライアントからSupabaseへ直接接続。</p>
        <div className={styles.techDetails}><div><h3>Webとモバイルを共通の技術で</h3><p>同じプロジェクトでWebとモバイルの画面を開発。Web表示にはReact Native Webを使用しています。</p></div><div><h3>WebとAPIをまとめて配信</h3><p>Railway向けに、Webの静的ファイルとAPIを同じサービスから配信する構成を用意しています。</p></div></div>
      </div></section>

      <section id="portfolio-engineering" className={`${styles.container} ${styles.section}`} aria-labelledby="portfolio-engineering-title">
        <div className={styles.sectionHeading}><div><p className={styles.eyebrow}>ENGINEERING</p><h2 id="portfolio-engineering-title">開発で工夫したこと</h2></div><p className={styles.sectionNote}>見える画面の、その裏側にも。</p></div>
        <div className={styles.engineeringList}>{engineering.map(item => <article key={item.number} className={styles.engineeringItem}><span className={styles.engineeringNumber}>{item.number}</span><h3>{item.title}</h3><div><p className={styles.bodyCopy}>{item.body}</p><ul className={styles.tags} aria-label="関連する技術">{item.tags.map(tag => <li key={tag}>{tag}</li>)}</ul></div></article>)}</div>
      </section>

      <section className={styles.closing} aria-labelledby="portfolio-closing-title"><div className={styles.container}><p className={styles.eyebrow}>LET’S CONNECT</p><h2 id="portfolio-closing-title">次の「いま暇」を、<br />誰かと一緒に。</h2><p>暇な時間の共有から、友人との交流が生まれることを目指しています。Webアプリとソースコードをご覧いただけます。</p><div className={styles.actions}><AppButton entry={entry} onOpenApp={onOpenApp} /><GitHubLink /></div></div></section>
    </main>
    <footer className={`${styles.container} ${styles.footer}`}><a className={styles.footerBrand} href="#portfolio-main">imahima</a><p>チキン南蛮風ライス組 / TEAM PROJECT</p><GitHubLink quiet /></footer>
  </div>;
}
