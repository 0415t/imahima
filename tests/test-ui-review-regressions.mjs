import assert from 'node:assert/strict';
import test from 'node:test';

import { loadSource } from './helpers/load-source.ts';

const createElement = (type, props, ...children) => ({ type, props, children });

function loadModule(path, modules, globals = {}) {
  return loadSource(path, modules, { React: { createElement }, ...globals });
}

function loadPreview() {
  let state = [];
  let cursor = 0;
  const preview = loadModule('app/(tabs)/preview.tsx', {
    react: { useState: (initial) => {
      const index = cursor++;
      if (state[index] === undefined) state[index] = initial;
      return [state[index], (next) => { state[index] = next; }];
    } },
    'expo-router': { Redirect: 'redirect' },
    '@/components/groups/group-card': { GroupCard: 'group-card' },
    '@/components/screen-layout': { ScreenLayout: 'screen-layout' },
    '@/components/ui/button': { Button: 'button' },
    '@/components/ui/switch': { Switch: 'switch' },
    '@/components/ui/text-field': { TextField: 'text-field' },
  }, { __DEV__: true });
  return () => {
    cursor = 0;
    return preview.default();
  };
}

function loadButton() {
  return loadModule('components/ui/button.tsx', {
    'react-native': {
      ActivityIndicator: 'spinner',
      Pressable: 'pressable',
      StyleSheet: { create: (styles) => styles },
      Text: 'text',
    },
    '@/constants/design-tokens': { DesignTokens: {
      colors: { primary: '#000', surface: '#fff', secondary: '#eee', text: '#111', border: '#ddd', dangerBackground: '#fee', danger: '#900' },
      spacing: { large: 16 }, radii: { button: 16 }, sizes: { buttonHeight: 52 }, typography: { button: 16 },
    } },
  }).Button;
}

function loadSwitch(platform = 'web') {
  return loadModule('components/ui/switch.tsx', {
    'expo-image': { Image: 'image' },
    'react-native': { Platform: { OS: platform }, Pressable: 'pressable', StyleSheet: { create: (styles) => styles } },
    '@/constants/design-tokens': { DesignTokens: { sizes: { switchWidth: 48, switchHeight: 28 } } },
    '@/assets/figma/ui-kit/switch-on.svg': 'switch-on',
    '@/assets/figma/ui-kit/switch-off.svg': 'switch-off',
  }).Switch;
}

function loadBottomNavigation(platform, routeOptions, otherRouteOptions = {}) {
  let keyboardVisible = false;
  let keyboardRevision = 0;
  let effectCleanup;
  let effectDependencies;
  const listeners = new Map();
  const removed = [];
  const useState = (initial) => [keyboardRevision, (next) => {
    keyboardRevision = typeof next === 'function' ? next(keyboardRevision) : next;
  }];
  const useEffect = (callback, dependencies) => {
    if (dependencies?.some((value, index) => value !== effectDependencies?.[index]) || !effectDependencies) {
      effectCleanup?.();
      effectCleanup = callback();
      effectDependencies = dependencies;
    }
  };
  const Keyboard = {
    isVisible: () => keyboardVisible,
    addListener: (event, listener) => {
      listeners.set(event, listener);
      return { remove: () => { removed.push(event); listeners.delete(event); } };
    },
  };
  const emit = (event) => {
    if (event === 'keyboardDidShow') keyboardVisible = true;
    if (event === 'keyboardDidHide') keyboardVisible = false;
    listeners.get(event)?.();
  };
  const navigationModule = loadModule('components/navigation/bottom-navigation.tsx', {
    react: { useEffect, useState },
    'expo-image': { Image: 'image' },
    'expo-router/build/react-navigation/bottom-tabs': {},
    'react-native': {
      Keyboard,
      Platform: { OS: platform },
      Pressable: 'pressable',
      StyleSheet: { create: (styles) => styles },
      Text: 'text',
      View: 'view',
    },
    'react-native-safe-area-context': { useSafeAreaInsets: () => ({ bottom: 0 }) },
    '@/constants/design-tokens': { DesignTokens: { colors: { surface: '#fff', muted: '#777', primary: '#16775a' }, sizes: { navigationHeight: 56, navigationIcon: 24 }, typography: { navigationLabel: 12 } } },
    '@/assets/figma/ui-kit/nav-home-active.svg': 'home-active',
    '@/assets/figma/ui-kit/nav-home-inactive.svg': 'home-inactive',
    '@/assets/figma/ui-kit/nav-groups-active.svg': 'groups-active',
    '@/assets/figma/ui-kit/nav-groups-inactive.svg': 'groups-inactive',
    '@/assets/figma/ui-kit/nav-account-active.svg': 'account-active',
    '@/assets/figma/ui-kit/nav-account-inactive.svg': 'account-inactive',
  }, {
    useState,
    useEffect,
  });
  const routes = [
    { key: 'home', name: 'home' },
    { key: 'groups', name: 'groups' },
  ];
  const descriptors = {
    home: { options: routeOptions },
    groups: { options: otherRouteOptions },
  };
  const render = (index = 0) => navigationModule.BottomNavigation({
    state: { routes, index },
    descriptors,
    insets: { bottom: 0 },
    navigation: { emit: () => ({ defaultPrevented: false }), navigate: () => {} },
  });
  return { render, listeners, removed, emit, setRouteOptions: (options) => { descriptors.home.options = options; }, cleanup: () => effectCleanup?.() };
}

test('preview switches keep independent values', () => {
  const render = loadPreview();
  const getSwitches = () => render().children.filter((child) => child.type === 'switch');

  let [notifications, chat] = getSwitches();
  assert.equal(notifications.props.value, false);
  assert.equal(chat.props.value, true);

  notifications.props.onValueChange(true);
  [notifications, chat] = getSwitches();
  assert.equal(notifications.props.value, true);
  assert.equal(chat.props.value, true);

  chat.props.onValueChange(false);
  [notifications, chat] = getSwitches();
  assert.equal(notifications.props.value, true);
  assert.equal(chat.props.value, false);
});

test('loading button retains a title-based accessibility label and honors overrides', () => {
  const Button = loadButton();
  const defaultLabel = Button({ title: 'Continue', loading: true });
  const explicitLabel = Button({ title: 'Continue', loading: true, accessibilityLabel: 'Saving changes' });

  assert.equal(defaultLabel.props.accessibilityLabel, 'Continue');
  assert.equal(explicitLabel.props.accessibilityLabel, 'Saving changes');
  assert.equal(defaultLabel.children[0].type, 'spinner');
});

for (const [platform, showEvent, hideEvent] of [
  ['ios', 'keyboardDidShow', 'keyboardDidHide'],
  ['android', 'keyboardDidShow', 'keyboardDidHide'],
]) {
  test(`bottom navigation hides on the current route keyboard events on ${platform} and removes listeners`, () => {
    const nav = loadBottomNavigation(platform, { tabBarHideOnKeyboard: true });
    assert.notEqual(nav.render(), null);
    assert.deepEqual([...nav.listeners.keys()], [showEvent, hideEvent]);

    nav.emit(showEvent);
    assert.equal(nav.render(), null);
    nav.emit(hideEvent);
    assert.notEqual(nav.render(), null);

    nav.cleanup();
    assert.deepEqual(nav.removed, [showEvent, hideEvent]);
  });
}

test('bottom navigation does not hide for another route option when the current route opts out', () => {
  const nav = loadBottomNavigation('android', { tabBarHideOnKeyboard: false }, { tabBarHideOnKeyboard: true });
  assert.notEqual(nav.render(0), null);
  assert.equal(nav.listeners.size, 0);
});

test('Web switch toggles with Space only, prevents browser activation, and ignores disabled input', () => {
  const Switch = loadSwitch();
  const changes = [];
  const enabled = Switch({ value: false, onValueChange: (value) => changes.push(value) });
  let defaultPrevented = false;
  enabled.props.onKeyDown({ key: ' ', preventDefault: () => { defaultPrevented = true; } });
  assert.equal(defaultPrevented, true);
  assert.deepEqual(changes, [true]);

  enabled.props.onKeyDown({ key: 'Enter', preventDefault: () => { throw new Error('Enter should use Pressable activation'); } });
  assert.deepEqual(changes, [true]);
  enabled.props.onPress();
  assert.deepEqual(changes, [true, true]);

  const disabledChanges = [];
  const disabled = Switch({ value: false, disabled: true, onValueChange: (value) => disabledChanges.push(value) });
  disabled.props.onKeyDown({ key: ' ', preventDefault: () => {} });
  disabled.props.onPress();
  assert.deepEqual(disabledChanges, []);
});
