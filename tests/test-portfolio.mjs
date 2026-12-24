import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';

import { loadSource } from './helpers/load-source.ts';

const createElement = (type, props, ...children) => typeof type === 'function'
  ? type({ ...props, children })
  : { type, props: props ?? {}, children };

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== 'object') return [];
  return [tree, ...nodes(tree.children)];
}

function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join('');
  if (tree === null || tree === undefined || typeof tree === 'boolean') return '';
  return typeof tree === 'object' ? text(tree.children) : String(tree);
}

function render(entry) {
  const navigations = [];
  const react = { createElement };
  const modules = {
    react,
    'expo-router': { useRouter: () => ({ push: value => navigations.push(value) }) },
    '@/lib/entry-auth': { useEntryAuth: () => entry },
    'react-native': { Pressable: 'button', StyleSheet: { create: value => value } },
    '@/components/themed-text': { ThemedText: 'span' },
    '@/components/themed-view': { ThemedView: 'div' },
  };
  if (existsSync('components/portfolio/portfolio-page.tsx')) {
    const tokens = loadSource('constants/design-tokens.ts', {});
    modules['@/components/portfolio/portfolio-page'] = loadSource('components/portfolio/portfolio-page.tsx', {
      react,
      '@/constants/design-tokens': tokens,
      './portfolio.module.css': { default: new Proxy({}, { get: (_target, key) => String(key) }) },
    }, { React: react });
  }
  const path = existsSync('app/index.web.tsx') ? 'app/index.web.tsx' : 'app/index.tsx';
  const entryModule = loadSource(path, modules, { React: react });
  const tree = entryModule.default();
  const buttons = nodes(tree).filter(node => node.type === 'button');
  return { tree, buttons, navigations };
}

function click(button) {
  (button.props.onClick ?? button.props.onPress)();
}

test('portfolio stays readable and GitHub remains available while authentication is pending', () => {
  const { tree } = render({ destination: null, message: 'ログイン状態を確認中です。' });
  assert.match(text(tree), /ひまな時間を、/);
  assert.match(text(tree), /誰かとつながる時間に。/);
  assert.match(text(tree), /使用技術/);
  assert.match(text(tree), /開発で工夫したこと/);
  assert.ok(nodes(tree).some(node => node.type === 'a' && node.props.href === 'https://github.com/0415t/imahima'));
});

test('all app entry controls stay disabled until the existing auth context supplies a destination', () => {
  const { buttons } = render({ destination: null });
  assert.ok(buttons.length > 0);
  for (const button of buttons) assert.equal(button.props.disabled, true);
});

for (const [state, destination] of [['signed out', '/sign-in'], ['signed in', '/(tabs)/home']]) {
  test(`every app entry preserves the ${state} destination`, () => {
    const { buttons, navigations } = render({ destination });
    assert.ok(buttons.length > 0);
    for (const button of buttons) {
      assert.equal(Boolean(button.props.disabled), false);
      click(button);
    }
    assert.deepEqual(navigations, buttons.map(() => destination));
  });
}

test('a failed authentication read retries instead of navigating, without hiding the portfolio', () => {
  let retries = 0;
  const { tree, buttons, navigations } = render({ destination: '/sign-in', retry: () => { retries++; }, message: 'ログイン状態を確認できませんでした。', retryHint: 'ログイン状態の確認を再試行します' });
  assert.match(text(tree), /ひまな時間を、/);
  for (const button of buttons) click(button);
  assert.equal(retries, buttons.length);
  assert.deepEqual(navigations, []);
  assert.match(text(tree), /ログイン状態を確認できませんでした。/);
});

test('unapproved PDF is not offered and external links remain safe during auth failure', () => {
  const { tree } = render({ destination: null, message: 'ログイン状態を確認できませんでした。' });
  assert.doesNotMatch(text(tree), /最終発表資料|公開準備中/);
  for (const node of nodes(tree)) {
    if (node.props.href) assert.doesNotMatch(node.props.href, /\.pdf(?:[?#]|$)|\/documents\//i);
    if (node.type === 'a' && node.props.target === '_blank') {
      assert.match(node.props.rel, /noopener/);
      assert.match(node.props.rel, /noreferrer/);
    }
  }
});


for (const [internal, publicMessage] of [
  ['ログイン状態を確認中です。', 'ログイン状態を確認しています。'],
  ['ログイン状態を確認できませんでした。', 'ログイン状態を確認できませんでした。もう一度お試しください。'],
  ['ログアウト処理中です。', 'ログアウトしています。しばらくお待ちください。'],
  ['ログアウトを完了できませんでした。', 'ログアウトを完了できませんでした。もう一度お試しください。'],
]) {
  test(`presents a readable public status for ${internal}`, () => {
    const { tree, buttons } = render({ destination: null, message: internal });
    const statuses = nodes(tree).filter(node => node.props.role === 'status');
    assert.equal(statuses.length, 1);
    assert.equal(text(statuses[0]), publicMessage);
    for (const button of buttons) {
      assert.equal(button.props.disabled, true);
      assert.equal(button.props['aria-describedby'], statuses[0].props.id);
    }
  });
}

test('configuration details are replaced with a public message without enabling app entry', () => {
  const { tree, buttons } = render({ destination: null, message: 'Supabaseの接続設定がありません。EXPO_PUBLIC_SUPABASE_URLとEXPO_PUBLIC_SUPABASE_ANON_KEYを設定してください。' });
  assert.match(text(tree), /現在、Webアプリに接続できません。/);
  assert.doesNotMatch(text(tree), /EXPO_PUBLIC_|Supabaseの接続設定/);
  for (const button of buttons) assert.equal(button.props.disabled, true);
});

test('unknown technical errors are not echoed into public copy or control hints and retry is preserved', () => {
  let retries = 0;
  const { tree, buttons, navigations } = render({ destination: null, message: 'Internal failure at /private/config: PRIVATE_BACKEND_URL', retryHint: 'Retry PRIVATE_BACKEND_URL', retry: () => { retries++; } });
  assert.match(text(tree), /現在、Webアプリに接続できません。/);
  assert.doesNotMatch(text(tree), /PRIVATE_BACKEND_URL|private\/config/);
  for (const button of buttons) {
    assert.equal(button.props.disabled, false);
    assert.doesNotMatch(button.props.title ?? '', /PRIVATE_BACKEND_URL/);
    click(button);
  }
  assert.equal(retries, buttons.length);
  assert.deepEqual(navigations, []);
});


test('official award results remain accessible in a new tab independently of app authentication', () => {
  for (const entry of [{ destination: null }, { destination: null, message: 'ログイン状態を確認できませんでした。', retry: () => {} }]) {
    const { tree } = render(entry);
    const links = nodes(tree).filter(node => node.type === 'a' && node.props.href === 'https://www.challecara.org/contest2026');
    assert.equal(links.length, 1);
    assert.match(text(links[0]), /公式サイトで受賞結果を見る/);
    assert.equal(links[0].props.target, '_blank');
    assert.match(links[0].props.rel, /noopener/);
    assert.match(links[0].props.rel, /noreferrer/);
  }
});

test('award recognition follows the hero immediately, before the existing introduction', () => {
  const { tree } = render({ destination: '/sign-in' });
  const main = nodes(tree).find(node => node.type === 'main');
  const blocks = main.children.flat().filter(node => node && typeof node === 'object');
  assert.equal(blocks[0].props['aria-labelledby'], 'portfolio-title');
  assert.equal(blocks[1].props.id, 'portfolio-awards');
  assert.equal(blocks[1].props['aria-labelledby'], 'portfolio-awards-title');
  const date = nodes(blocks[1]).find(node => node.type === 'time');
  assert.ok(date);
  assert.equal(date.props.dateTime, '2026-12-12');
});
