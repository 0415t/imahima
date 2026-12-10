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
      StyleSheet: { create: (styles) => styles, flatten: (style) => style },
      Text: 'text',
    },
    '@/constants/design-tokens': { DesignTokens: {
      colors: { primary: '#000', surface: '#fff', secondary: '#eee', text: '#111', border: '#ddd', dangerBackground: '#fee', danger: '#900' },
      spacing: { large: 16 }, radii: { button: 16 }, sizes: { buttonHeight: 52 }, typography: { button: 16 },
    } },
  }).Button;
}

function loadSignIn({ auth = {}, diagnostics = {} } = {}) {
  const states = [];
  let cursor = 0;
  return () => {
    cursor = 0;
    const createTreeElement = (type, props, ...children) => typeof type === 'function'
      ? type({ ...props, children: children.length === 1 ? children[0] : children })
      : createElement(type, props, ...children);
    const react = {
      createElement: createTreeElement,
      useState: (initial) => {
        const index = cursor++;
        if (!(index in states)) states[index] = initial;
        return [states[index], (next) => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
      },
      useRef: (initial) => ({ current: initial }),
    };
    const screen = loadSource('app/sign-in.tsx', {
      react,
      'expo-router': { useRouter: () => ({ replace() {} }) },
      'react-native': { KeyboardAvoidingView: 'keyboard', Platform: { OS: 'web' }, Pressable: 'pressable', ScrollView: 'scroll', StyleSheet: { create: styles => styles }, Text: 'text', View: 'view' },
      'react-native-safe-area-context': { SafeAreaView: 'safe-area' },
      '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' },
      '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' } } },
      '@/lib/auth': { signInUser: async () => ({}), signUpUser: async () => ({}), ...auth },
      '@/lib/startup-diagnostics': {
        getStartupDiagnosticCode: () => undefined,
        getStartupDiagnosticReport: () => undefined,
        ...diagnostics,
      },
      '@/lib/auth-form-validation': { validateAuthForm: () => null },
      '@/lib/operation-lock': { createOperationLock: () => ({ acquire: () => true, release() {}, isLocked: () => false }) },
    }, { React: react });
    return screen.default();
  };
}

function loadTimerSettings() {
  const states = [];
  let cursor = 0;
  let callbackCursor = 0;
  const callbacks = [];
  const refs = [];
  let focusCleanup;
  let focusCallback;
  let resolveRequest;
  let rejectRequest;
  let replacements = 0;
  let backs = 0;
  let requestCount = 0;
  let requestBody;
  let revision = 0;
  let focused = true;
  const react = {
    createElement,
    useState: initial => {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
    },
    useRef: initial => { const index = cursor++; return refs[index] ??= { current: initial }; },
    useCallback: (fn, deps) => {
      const index = callbackCursor++;
      const previous = callbacks[index];
      if (!previous || previous.deps.length !== deps.length || deps.some((value, key) => !Object.is(value, previous.deps[key]))) callbacks[index] = { deps, value: fn };
      return callbacks[index].value;
    },
  };
  const screen = loadSource('app/(tabs)/timer-settings.tsx', {
    react,
    'expo-router': { Link: 'link', useRouter: () => ({ back() { backs++; }, replace() { replacements++; } }), useFocusEffect: callback => {
      if (focusCallback !== callback) { focusCleanup?.(); focusCallback = callback; focusCleanup = callback(); }
    } },
    'react-native': { Pressable: 'pressable', ScrollView: 'scroll', StyleSheet: { create: styles => styles }, Text: 'text', View: 'view' },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' },
    '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' }, '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', surface: '#fff', text: '#203d36', muted: '#6b7c76', secondary: '#e3f5e9', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' }, sizes: {}, spacing: {}, radii: {}, typography: {} } },
    '@/lib/api-url': { apiBaseUrl: () => 'http://localhost:3000/api' }, '@/lib/logout': { logoutFlow: { revision: () => revision, canUseSession: async () => true } },
    '@/lib/supabase': { supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'test' } } }) } } },
    '@/lib/operation-lock': loadSource('lib/operation-lock.ts', {}),
  }, { React: react, fetch: (_url, init) => { requestCount++; requestBody = init.body; return new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; }); } });
  const render = () => { cursor = 0; callbackCursor = 0; return screen.default(); };
  return {
    render,
    fail() { rejectRequest(new Error('network')); },
    succeed(result = { is_free: true, free_until: new Date(Date.now() + 60 * 60_000).toISOString() }) { resolveRequest({ ok: true, json: async () => result }); },
    get replacements() { return replacements; },
    get backs() { return backs; },
    get requestCount() { return requestCount; },
    get requestBody() { return requestBody; },
    setRevision(value) { revision = value; },
    blur() { focused = false; focusCleanup?.(); focusCallback = undefined; },
    focus() { focused = true; render(); },
    isFocused() { return focused; },
  };
}

function loadHomeScreen() {
  const states = [];
  const refs = [];
  const callbacks = [];
  let cursor = 0;
  let callbackCursor = 0;
  let focusCallback;
  let focusCleanup;
  let intervalCallback;
  let appState = 'active';
  let elapsedMs = 0;
  let revision = 0;
  const appStateListeners = new Set();
  const logoutListeners = new Set();
  const availabilityListeners = new Set();
  const profileReads = [];
  const lockListeners = new Set();
  const availabilityLock = {
    acquire: () => true,
    release() {},
    isLocked: () => false,
    subscribe(listener) { lockListeners.add(listener); return () => lockListeners.delete(listener); },
  };
  const supabase = {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'user-1' }, access_token: 'test-token' } }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => new Promise(resolve => profileReads.push({ resolve })) }) }) }),
  };
  const react = {
    createElement,
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
    },
    useRef(initial) { const index = cursor++; return refs[index] ??= { current: initial }; },
    useCallback(fn, deps) {
      const index = callbackCursor++;
      const previous = callbacks[index];
      if (!previous || previous.deps.length !== deps.length || deps.some((value, key) => !Object.is(value, previous.deps[key]))) callbacks[index] = { deps, value: fn };
      return callbacks[index].value;
    },
  };
  const screen = loadSource('app/(tabs)/home.tsx', {
    react,
    'expo-router': { useRouter: () => ({ push() {}, replace() {} }), useFocusEffect: callback => {
      if (focusCallback !== callback) { focusCleanup?.(); focusCallback = callback; focusCleanup = callback(); }
    } },
    'react-native': {
      ActivityIndicator: 'spinner', AppState: {
        get currentState() { return appState; },
        addEventListener(_event, listener) { appStateListeners.add(listener); return { remove: () => appStateListeners.delete(listener) }; },
      }, Pressable: 'pressable', ScrollView: 'scroll', StyleSheet: { create: value => value }, Text: 'text', View: 'view',
    },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' },
    '@/components/groups/group-card': { GroupCard: 'group-card' },
    '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', secondary: '#e3f5e9', surface: '#fff', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' }, spacing: {}, radii: {}, sizes: {}, typography: {} } },
    '@/lib/api-url': { apiBaseUrl: () => 'http://localhost:3000/api' },
    '@/lib/availability-events': {
      subscribeAvailabilityChanged(listener) { availabilityListeners.add(listener); return () => availabilityListeners.delete(listener); },
      notifyAvailabilityChanged() { for (const listener of availabilityListeners) listener(); },
    },
    '@/lib/logout': { logoutFlow: {
      revision: () => revision,
      canUseSession: async () => true,
      subscribe(listener) { logoutListeners.add(listener); return () => logoutListeners.delete(listener); },
    } },
    '@/lib/operation-lock': { getSharedOperationLock: () => availabilityLock },
    '@/lib/supabase': { supabase },
    '@/lib/home-state': { formatRemaining: () => '30分', isEffectivelyFree: value => Boolean(value) },
  }, {
    React: react,
    setInterval(callback) { intervalCallback = callback; return 1; },
    clearInterval() { intervalCallback = undefined; },
    fetch: async (_url, init) => init?.method === 'PUT'
      ? { ok: true, json: async () => ({ is_free: false, free_until: null }) }
      : { ok: true, json: async () => ({ groups: [] }) },
  });
  return {
    render() { cursor = 0; callbackCursor = 0; return screen.default(); },
    resolveProfile(index, profile) { profileReads[index]?.resolve({ data: profile, error: null }); },
    get profileReadCount() { return profileReads.length; },
    tick(milliseconds = 30_000) { elapsedMs += milliseconds; intervalCallback?.(); },
    get elapsedMs() { return elapsedMs; },
    changeAppState(state) { appState = state; for (const listener of appStateListeners) listener(state); },
    changeAuth() { revision += 1; for (const listener of logoutListeners) listener(); },
    blur() { focusCleanup?.(); focusCallback = undefined; },
    get availabilityListenerCount() { return availabilityListeners.size; },
    cleanup() { focusCleanup?.(); focusCleanup = undefined; },
  };
}

function loadNotificationSettings() {
  const states = [];
  const refs = [];
  const callbacks = [];
  let cursor = 0;
  let callbackCursor = 0;
  let effectCursor = 0;
  const effectSlots = [];
  let focusCallback;
  let focusCleanup;
  const updates = [];
  const react = {
    createElement,
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
    },
    useRef(initial) { const index = cursor++; return refs[index] ??= { current: initial }; },
    useCallback(fn, deps) {
      const index = callbackCursor++;
      const previous = callbacks[index];
      if (!previous || deps.length !== previous.deps.length || deps.some((value, key) => !Object.is(value, previous.deps[key]))) callbacks[index] = { deps, value: fn };
      return callbacks[index].value;
    },
    useEffect(callback, deps = []) {
      const index = effectCursor++;
      const previous = effectSlots[index];
      if (!previous || deps.length !== previous.deps.length || deps.some((value, key) => !Object.is(value, previous.deps[key]))) {
        previous?.cleanup?.();
        effectSlots[index] = { deps, cleanup: callback() };
      }
    },
  };
  const screen = loadSource('app/(tabs)/account/settings.tsx', {
    react,
    'expo-router': { useRouter: () => ({ replace() {}, push() {}, back() {} }), useFocusEffect: callback => {
      if (focusCallback !== callback) { focusCleanup?.(); focusCallback = callback; focusCleanup = callback(); }
    } },
    'react-native': { ActivityIndicator: 'spinner', Modal: 'modal', StyleSheet: { create: styles => styles }, Text: 'text', View: 'view' },
    '@/components/screen-layout': { ScreenLayout: 'screen-layout' },
    '@/components/ui/button': { Button: 'button' }, '@/components/ui/switch': { Switch: 'switch' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', surface: '#fff', text: '#203d36', muted: '#6b7c76', border: '#dfe7df', danger: '#b84949', dangerBackground: '#fff0ee' }, spacing: {}, radii: {}, sizes: {}, typography: {} } },
    '@/lib/account-api': {
      getAccountProfile: async () => ({ email: 'test@example.test' }),
      getNotificationSettings: async () => ({ member_free: true, chat_message: true, free_end: true }),
      updateNotificationSetting(key, value) { return new Promise(resolve => updates.push({ key, value, resolve })); },
    },
    '@/lib/logout': { logoutFlow: { revision: () => 0, signOut: async () => ({ error: null }) } },
    '@/lib/operation-lock': loadSource('lib/operation-lock.ts', {}),
  }, { React: react });
  return {
    render() { cursor = 0; callbackCursor = 0; effectCursor = 0; return screen.default(); },
    updates,
    cleanup() { focusCleanup?.(); effectSlots.forEach(effect => effect?.cleanup?.()); },
  };
}

function loadProfileEditor() {
  const states = [];
  const refs = [];
  const callbacks = [];
  let cursor = 0;
  let callbackCursor = 0;
  let focusCallback;
  let focusCleanup;
  let cleanup;
  let resolveSave;
  let profileName = 'Name';
  let profileReads = 0;
  const replacements = [];
  const react = {
    createElement,
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
    },
    useRef(initial) { const index = cursor++; return refs[index] ??= { current: initial }; },
    useCallback(fn, deps) {
      const index = callbackCursor++;
      const previous = callbacks[index];
      if (!previous || previous.deps.length !== deps.length || deps.some((value, key) => !Object.is(value, previous.deps[key]))) callbacks[index] = { deps, value: fn };
      return callbacks[index].value;
    },
    useEffect(callback) { if (!cleanup) cleanup = callback(); },
  };
  const screen = loadSource('app/(tabs)/account/profile.tsx', {
    react,
    'expo-router': { useRouter: () => ({ replace: href => replacements.push(href), back() { replacements.push('back'); } }), useFocusEffect: callback => {
      if (focusCallback !== callback) { focusCleanup?.(); focusCallback = callback; focusCleanup = callback(); }
    } },
    'react-native': { ActivityIndicator: 'spinner', Pressable: 'pressable', StyleSheet: { create: styles => styles }, Text: 'text' },
    '@/components/screen-layout': { ScreenLayout: 'screen-layout' }, '@/components/ui/button': { Button: 'button' }, '@/components/ui/text-field': { TextField: 'text-field' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#16775a', text: '#203d36', muted: '#6b7c76', danger: '#b84949', dangerBackground: '#fff0ee' }, spacing: {}, radii: {}, sizes: {}, typography: {} } },
    '@/lib/account-api': {
      getAccountProfile: async () => { profileReads += 1; return { profile: { username: profileName } }; },
      updateDisplayName: name => new Promise(resolve => { resolveSave = () => { profileName = name; resolve(); }; }),
    },
    '@/lib/display-name': { normalizeDisplayName: value => value.trim() },
    '@/lib/operation-lock': loadSource('lib/operation-lock.ts', {}),
    '@/lib/logout': { logoutFlow: { revision: () => 0 } },
  }, { React: react });
  return {
    render() { cursor = 0; callbackCursor = 0; return screen.default(); },
    resolveSave() { resolveSave?.(); },
    replacements,
    get profileReads() { return profileReads; },
    blur() { focusCleanup?.(); focusCallback = undefined; },
    cleanup() { cleanup?.(); focusCleanup?.(); },
  };
}

function loadChatScreen() {
  const states = [];
  let cursor = 0;
  const react = {
    createElement,
    Fragment: 'fragment',
    useState(initial) {
      const index = cursor++;
      if (!(index in states)) states[index] = initial;
      return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
    },
    useRef(initial) { return { current: initial }; },
    useCallback(fn) { return fn; },
  };
  const replacements = [];
  const screen = loadSource('app/(tabs)/groups/[id]/chat.tsx', {
    react,
    'expo-router': {
      useRouter: () => ({ replace: route => replacements.push(route), back() { replacements.push('back'); } }),
      useLocalSearchParams: () => ({ id: 'group-123' }),
      useFocusEffect() {},
    },
    'react-native': {
      ActivityIndicator: 'spinner', KeyboardAvoidingView: 'keyboard', Modal: 'modal', Platform: { OS: 'web' },
      Pressable: 'pressable', ScrollView: 'scroll', StyleSheet: { create: styles => styles }, Text: 'text',
      TextInput: 'text-input', useWindowDimensions: () => ({ width: 390 }), View: 'view',
    },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' },
    '@/components/ui/button': { Button: 'button' },
    '@/constants/design-tokens': { DesignTokens: { colors: { primary: '#000', text: '#111', muted: '#555', surface: '#fff', danger: '#900', dangerBackground: '#fee' }, spacing: {}, radii: {}, sizes: {}, typography: {} } },
    '@/lib/chat-api': { createClientMessageId: () => 'client-id', deleteChatMessage: async () => ({}), getChatHistory: async () => ({ messages: [], sync_event_seq: '0' }), getChatUpdates: async () => ({ messages: [], next_after_event_seq: '0', has_more: false }), sendChatMessage: async () => ({}) },
    '@/lib/chat-state': { formatMessageTime: () => '', mergeMessageStates: (current, updates) => [...current, ...updates] },
    '@/lib/chat-request-state': { createChatRequestState: () => ({}) },
    '@/lib/groups-api': { getGroup: async () => ({ name: '' }), getGroupMembers: async () => ({ members: [] }) },
    '@/lib/logout': { logoutFlow: { canUseSession: async () => true } },
    '@/lib/supabase': { supabase: null },
  }, { React: react });
  return { render() { cursor = 0; return screen.default(); }, replacements };
}

function loadSwitch(platform = 'web') {
  return loadModule('components/ui/switch.tsx', {
    'expo-image': { Image: 'image' },
    'expo-router': { Link: 'link' },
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
    'expo-router': { Link: 'link' },
    'expo-image': { Image: 'image' },
    'expo-router/build/react-navigation/bottom-tabs': {},
    'react-native': {
      Keyboard,
      Platform: { OS: platform },
      Pressable: 'pressable',
      StyleSheet: { create: (styles) => styles, flatten: (style) => style },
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
    { key: 'explore', name: 'explore' },
  ];
  const descriptors = {
    home: { options: routeOptions },
    groups: { options: otherRouteOptions },
    explore: { options: {} },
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

test('tab navigation uses history so nested tab routes can return to their originating list', () => {
  const layout = loadModule('app/(tabs)/_layout.tsx', {
    'expo-router': { Redirect: 'redirect', Tabs: 'tabs' },
    'react-native': { Platform: { OS: 'web' } },
    '@/components/navigation/bottom-navigation': { BottomNavigation: 'bottom-navigation' },
    '@/lib/entry-auth': { useEntryAuth: () => ({ protectedGate: null, signedIn: true }) },
  });
  const tree = layout.default();
  assert.equal(tree.type, 'tabs');
  assert.equal(tree.props.backBehavior, 'history');
});

test('shared screen scroll view keeps the first keyboard tap for buttons', () => {
  const screen = loadModule('components/screen-layout.tsx', {
    'react-native': { Platform: { OS: 'ios' }, ScrollView: 'scroll', StyleSheet: { create: value => value }, Text: 'text', View: 'view' },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' },
    '@/constants/design-tokens': { DesignTokens: { colors: { surface: '#fff' }, spacing: { page: 16 } } },
  });
  const find = node => {
    if (!node || typeof node !== 'object') return undefined;
    if (node.type === 'scroll') return node;
    for (const child of node.children ?? []) { const found = find(child); if (found) return found; }
  };
  const scroll = find(screen.ScreenLayout({ title: 'test' }));
  assert.equal(scroll.props.keyboardShouldPersistTaps, 'handled');
  assert.equal(scroll.props.automaticallyAdjustKeyboardInsets, true);
});

test('shared screen enables keyboard insets only on iOS', () => {
  const make = OS => loadModule('components/screen-layout.tsx', {
    'react-native': { Platform: { OS }, ScrollView: 'scroll', StyleSheet: { create: value => value }, Text: 'text', View: 'view' },
    'react-native-safe-area-context': { SafeAreaView: 'safe-area' },
    '@/constants/design-tokens': { DesignTokens: { colors: { surface: '#fff' }, spacing: { page: 16 } } },
  });
  for (const OS of ['android', 'web']) {
    const tree = make(OS).ScreenLayout({ title: 'test' });
    const scroll = tree.children[0];
    assert.equal(scroll.props.automaticallyAdjustKeyboardInsets, false);
    assert.equal(scroll.props.keyboardShouldPersistTaps, 'handled');
  }
});

test('loading button retains a title-based accessibility label and honors overrides', () => {
  const Button = loadButton();
  const defaultLabel = Button({ title: 'Continue', loading: true });
  const explicitLabel = Button({ title: 'Continue', loading: true, accessibilityLabel: 'Saving changes' });

  assert.equal(defaultLabel.props.accessibilityLabel, 'Continue');
  assert.equal(explicitLabel.props.accessibilityLabel, 'Saving changes');
  assert.equal(defaultLabel.children[0].type, 'spinner');
});

test('authentication fields expose their visible labels to assistive technology', () => {
  const tree = loadSignIn()();
  const inputs = [];
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'text-field') inputs.push(node);
    for (const child of node.children ?? []) {
      if (Array.isArray(child)) child.forEach(visit);
      else visit(child);
    }
  };
  visit(tree);
  assert.equal(inputs.length, 2);
  assert.ok(inputs.every(input => typeof input.props.accessibilityLabel === 'string' && input.props.accessibilityLabel.length > 0));
});

test('sign-in displays only fixed diagnostic details for a tagged native failure', async () => {
  const secretError = new Error('native failure at /private/path token=secret');
  const report = {
    phase: 'login', nativeStatus: 'unavailable', nativeCode: 'NATIVE_STATUS_UNAVAILABLE',
    checks: [
      { name: 'secure-enclave', status: 'OK', code: 'SECURE_ENCLAVE_AVAILABLE' },
      { name: 'application-support', status: 'FAILED', code: 'APP_SUPPORT_UNAVAILABLE' },
      { name: 'identity-marker', status: 'NOT_CHECKED', code: 'DIAGNOSTIC_NOT_CHECKED' },
    ],
  };
  const screen = loadSignIn({
    auth: { signInUser: async () => ({ session: null, error: secretError }) },
    diagnostics: {
      getStartupDiagnosticCode: error => error === secretError ? 'NATIVE_DEVICE_ID_READ_FAILED' : undefined,
      getStartupDiagnosticReport: error => error === secretError ? report : undefined,
    },
  });
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const found = Array.isArray(child) ? child.map(item => find(item, predicate)).find(Boolean) : find(child, predicate);
      if (found) return found;
    }
    return undefined;
  };
  const initial = screen();
  find(initial, node => node.type === 'button' && typeof node.props?.onPress === 'function').props.onPress();
  await new Promise(setImmediate);
  const rendered = JSON.stringify(screen());
  assert.match(rendered, /NATIVE_DEVICE_ID_READ_FAILED/);
  assert.match(rendered, /device diagnostics/);
  assert.match(rendered, /APP_SUPPORT_UNAVAILABLE/);
  assert.match(rendered, /NOT_CHECKED/);
  assert.doesNotMatch(rendered, /native failure|private\/path|token=secret/);
});

test('sign-up displays only fixed diagnostic details for a tagged native failure', async () => {
  const secretError = new Error('native failure at /private/path token=secret');
  const report = { phase: 'login', nativeStatus: 'unavailable', nativeCode: 'APP_SUPPORT_UNAVAILABLE', checks: [
    { name: 'application-support', status: 'FAILED', code: 'APP_SUPPORT_UNAVAILABLE' },
  ] };
  const screen = loadSignIn({
    auth: { signUpUser: async () => ({ user: null, session: null, error: secretError }) },
    diagnostics: {
      getStartupDiagnosticCode: error => error === secretError ? 'DEVICE_KEY_UNAVAILABLE' : undefined,
      getStartupDiagnosticReport: error => error === secretError ? report : undefined,
    },
  });
  const find = (node, predicate) => {
    if (!node || typeof node !== 'object') return undefined;
    if (predicate(node)) return node;
    for (const child of node.children ?? []) {
      const found = Array.isArray(child) ? child.map(item => find(item, predicate)).find(Boolean) : find(child, predicate);
      if (found) return found;
    }
    return undefined;
  };
  find(screen(), node => node.type === 'button' && node.props?.title === '新規登録').props.onPress();
  const signup = screen();
  find(signup, node => node.type === 'button' && node.props?.title === '登録する').props.onPress();
  await new Promise(setImmediate);
  const rendered = JSON.stringify(screen());
  assert.match(rendered, /DEVICE_KEY_UNAVAILABLE/);
  assert.match(rendered, /APP_SUPPORT_UNAVAILABLE/);
  assert.doesNotMatch(rendered, /native failure|private\/path|token=secret/);
});

test('timer options stay fixed while saving and become selectable after failure', async () => {
  const screen = loadTimerSettings();
  const findRadios = () => {
    const radios = [];
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'pressable' && node.props?.accessibilityRole === 'radio') radios.push(node);
      for (const child of node.children ?? []) {
        if (Array.isArray(child)) child.forEach(visit);
        else visit(child);
      }
    };
    visit(screen.render());
    return radios;
  };
  const findButton = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'button' && node.props?.loading !== undefined) return node;
    for (const child of node.children ?? []) {
      if (Array.isArray(child)) { const found = child.map(findButton).find(Boolean); if (found) return found; }
      else { const found = findButton(child); if (found) return found; }
    }
  };
  const button = findButton(screen.render());
  button.props.onPress();
  await new Promise(setImmediate);
  assert.ok(findRadios().every(radio => radio.props.disabled === true));
  screen.fail();
  await new Promise(setImmediate);
  assert.ok(findRadios().every(radio => radio.props.disabled === false));
  assert.equal(screen.replacements, 0);
});

test('custom timer accepts boundary and arbitrary integer minutes and sends the numeric value', async () => {
  for (const minutes of ['1', '45', '1440']) {
    const screen = loadTimerSettings();
    const find = (type, predicate = () => true) => {
      const visit = node => {
        if (!node || typeof node !== 'object') return;
        if (node.type === type && predicate(node)) return node;
        for (const child of node.children ?? []) {
          const found = Array.isArray(child) ? child.map(visit).find(Boolean) : visit(child);
          if (found) return found;
        }
      };
      return visit(screen.render());
    };
    const custom = find('pressable', node => node.props?.accessibilityLabel === '任意の時間');
    assert.ok(custom, 'the custom timer radio is available');
    custom.props.onPress();
    find('text-field').props.onChangeText(minutes);
    find('button', node => node.props?.loading !== undefined).props.onPress();
    await new Promise(setImmediate);
    assert.equal(screen.requestCount, 1);
    assert.equal(JSON.parse(screen.requestBody).duration_minutes, Number(minutes));
    screen.succeed(); await new Promise(setImmediate);
  }
});

test('custom timer rejects empty, fractional, and out-of-range values before sending', async () => {
  for (const minutes of ['', '1.5', '0', '1441']) {
    const screen = loadTimerSettings();
    const find = (type, predicate = () => true) => {
      const visit = node => {
        if (!node || typeof node !== 'object') return;
        if (node.type === type && predicate(node)) return node;
        for (const child of node.children ?? []) {
          const found = Array.isArray(child) ? child.map(visit).find(Boolean) : visit(child);
          if (found) return found;
        }
      };
      return visit(screen.render());
    };
    const custom = find('pressable', node => node.props?.accessibilityLabel === '任意の時間');
    assert.ok(custom, 'the custom timer radio is available');
    custom.props.onPress();
    find('text-field').props.onChangeText(minutes);
    find('button', node => node.props?.loading !== undefined).props.onPress();
    await new Promise(setImmediate);
    assert.equal(screen.requestCount, 0, `must reject ${JSON.stringify(minutes)}`);
  }
});

test('timer settings reports when the API preserved a different already-active deadline', async () => {
  const screen = loadTimerSettings();
  const findButton = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'button' && node.props?.loading !== undefined) return node;
    for (const child of node.children ?? []) {
      const found = Array.isArray(child) ? child.map(findButton).find(Boolean) : findButton(child);
      if (found) return found;
    }
  };
  findButton(screen.render()).props.onPress();
  await new Promise(setImmediate);
  screen.succeed({ is_free: true, free_until: new Date(Date.now() + 2 * 60 * 60_000).toISOString() });
  await new Promise(setImmediate);
  assert.match(JSON.stringify(screen.render()), /現在の暇タイマーが維持された/);
  assert.equal(screen.replacements, 0, 'a preserved prior deadline should remain visible for the user to review');
});

test('timer save cannot be repeated and does not navigate after blur or authentication revision change', async () => {
  const screen = loadTimerSettings();
  const find = (type, predicate = () => true) => {
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (node.type === type && predicate(node)) return node;
      for (const child of node.children ?? []) {
        const found = Array.isArray(child) ? child.map(visit).find(Boolean) : visit(child);
        if (found) return found;
      }
    };
    return visit(screen.render());
  };
  const button = find('button', node => node.props?.loading !== undefined);
  button.props.onPress(); button.props.onPress();
  await new Promise(setImmediate);
  assert.equal(screen.requestCount, 1);
  assert.equal(find('pressable', node => node.props?.accessibilityLabel === 'ホームに戻る').props.disabled, true);
  screen.blur(); screen.succeed(); await new Promise(setImmediate);
  assert.equal(screen.replacements, 0, 'a blurred screen must not force navigation');

  const switched = loadTimerSettings();
  const findSwitchedButton = () => {
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'button' && node.props?.loading !== undefined) return node;
      for (const child of node.children ?? []) {
        const found = Array.isArray(child) ? child.map(visit).find(Boolean) : visit(child);
        if (found) return found;
      }
    };
    return visit(switched.render());
  };
  findSwitchedButton().props.onPress(); await new Promise(setImmediate);
  switched.setRevision(1); switched.succeed(); await new Promise(setImmediate);
  assert.equal(switched.replacements, 0, 'a response from the previous auth revision must not navigate');
});

test('timer save from a previous focus cannot redirect after refocus, and its lock releases for a new save', async () => {
  const screen = loadTimerSettings();
  const findButton = () => {
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'button' && node.props?.loading !== undefined) return node;
      for (const child of node.children ?? []) {
        const found = Array.isArray(child) ? child.map(visit).find(Boolean) : visit(child);
        if (found) return found;
      }
    };
    return visit(screen.render());
  };
  findButton().props.onPress();
  await new Promise(setImmediate);
  screen.blur();
  screen.focus();
  assert.equal(findButton().props.disabled, true, 'the prior request keeps the shared lock through blur and refocus');
  screen.succeed();
  await new Promise(setImmediate);
  assert.equal(screen.replacements, 0, 'success from a previous focus generation cannot redirect');
  assert.equal(findButton().props.disabled, false, 'completion releases the shared lock');
  findButton().props.onPress();
  await new Promise(setImmediate);
  assert.equal(screen.requestCount, 2, 'a later save can start after the previous request completes');
  screen.succeed();
  await new Promise(setImmediate);
  assert.equal(screen.replacements, 1, 'the current focus generation may navigate after success');
});

test('timer failure from a previous focus cannot show an error after refocus and the operation can be retried', async () => {
  const screen = loadTimerSettings();
  const find = (type, predicate = () => true) => {
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (node.type === type && predicate(node)) return node;
      for (const child of node.children ?? []) {
        const found = Array.isArray(child) ? child.map(visit).find(Boolean) : visit(child);
        if (found) return found;
      }
    };
    return visit(screen.render());
  };
  find('button', node => node.props?.loading !== undefined).props.onPress();
  await new Promise(setImmediate);
  screen.blur();
  screen.focus();
  screen.fail();
  await new Promise(setImmediate);
  assert.doesNotMatch(JSON.stringify(screen.render()), /暇状態を更新できませんでした/, 'failure from a previous focus cannot publish an error');
  assert.equal(find('button', node => node.props?.loading !== undefined).props.disabled, false);
  find('button', node => node.props?.loading !== undefined).props.onPress();
  await new Promise(setImmediate);
  assert.equal(screen.requestCount, 2);
  screen.succeed();
  await new Promise(setImmediate);
  assert.equal(screen.replacements, 1);
});

test('timer save response after an auth revision change is ignored after refocus', async () => {
  const screen = loadTimerSettings();
  const findButton = () => {
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'button' && node.props?.loading !== undefined) return node;
      for (const child of node.children ?? []) {
        const found = Array.isArray(child) ? child.map(visit).find(Boolean) : visit(child);
        if (found) return found;
      }
    };
    return visit(screen.render());
  };
  findButton().props.onPress();
  await new Promise(setImmediate);
  screen.blur();
  screen.setRevision(1);
  screen.focus();
  screen.succeed();
  await new Promise(setImmediate);
  assert.equal(screen.replacements, 0, 'auth revision change prevents stale navigation after refocus');
});

test('home coalesces long-running ordinary polls without invalidating results or starting overlapping reads', async () => {
  const screen = loadHomeScreen();
  screen.render();
  await new Promise(setImmediate);
  assert.equal(screen.profileReadCount, 1);
  screen.tick(30_000);
  screen.tick(30_000);
  screen.tick(30_000);
  assert.ok(screen.elapsedMs >= 35_000, 'the response remains pending beyond the 30-second polling interval');
  await new Promise(setImmediate);
  assert.equal(screen.profileReadCount, 1, 'multiple polls during the 35+ second request coalesce');

  screen.resolveProfile(0, { id: 'user-1', username: 'First response', is_free: false, free_until: null });
  await new Promise(setImmediate);
  assert.match(JSON.stringify(screen.render()), /First response/, 'the in-flight response is not invalidated by ordinary polling');
  assert.equal(screen.profileReadCount, 2, 'coalesced polling starts one follow-up after completion');
  screen.resolveProfile(1, { id: 'user-1', username: 'Second response', is_free: false, free_until: null });
  await new Promise(setImmediate);
  assert.match(JSON.stringify(screen.render()), /Second response/, 'the follow-up result is rendered too');
  assert.equal(screen.profileReadCount, 2, 'no duplicate read is left in flight');
  screen.cleanup();
});

test('home drops queued refresh while backgrounded and refreshes when the app becomes active', async () => {
  const screen = loadHomeScreen();
  screen.render();
  await new Promise(setImmediate);
  screen.tick();
  await new Promise(setImmediate);
  screen.changeAppState('background');
  screen.resolveProfile(0, { id: 'user-1', username: 'Background completion', is_free: false, free_until: null });
  await new Promise(setImmediate);
  assert.equal(screen.profileReadCount, 1, 'queued work does not start another API read in the background');
  screen.changeAppState('active');
  await new Promise(setImmediate);
  assert.equal(screen.profileReadCount, 2, 'activation triggers a fresh read');
  screen.resolveProfile(1, { id: 'user-1', username: 'Active refresh', is_free: false, free_until: null });
  await new Promise(setImmediate);
  assert.match(JSON.stringify(screen.render()), /Active refresh/);
  screen.cleanup();
});

test('home preserves forced auth and availability invalidation and ignores responses after blur', async () => {
  const screen = loadHomeScreen();
  screen.render();
  await new Promise(setImmediate);
  screen.changeAuth();
  screen.resolveProfile(0, { id: 'user-1', username: 'Stale auth result', is_free: false, free_until: null });
  await new Promise(setImmediate);
  assert.doesNotMatch(JSON.stringify(screen.render()), /Stale auth result/);
  assert.equal(screen.profileReadCount, 2, 'auth change queues a fresh read after invalidating the old one');
  screen.resolveProfile(1, { id: 'user-1', username: 'Current auth result', is_free: true, free_until: '2099-01-01T00:00:00Z' });
  await new Promise(setImmediate);
  assert.match(JSON.stringify(screen.render()), /Current auth result/);

  screen.tick();
  await new Promise(setImmediate);
  assert.equal(screen.profileReadCount, 3);
  const tree = screen.render();
  const findOffButton = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'pressable' && JSON.stringify(node.children).includes('いま暇をOFF')) return node;
    for (const child of node.children ?? []) {
      const found = Array.isArray(child) ? child.map(findOffButton).find(Boolean) : findOffButton(child);
      if (found) return found;
    }
  };
  findOffButton(tree).props.onPress();
  await new Promise(setImmediate);
  assert.equal(screen.profileReadCount, 3, 'the availability event queues a forced read behind the old one');
  screen.resolveProfile(2, { id: 'user-1', username: 'Current auth result', is_free: true, free_until: '2099-01-01T00:00:00Z' });
  await new Promise(setImmediate);
  assert.doesNotMatch(JSON.stringify(screen.render()), /いま暇をOFF/, 'old profile availability cannot undo the successful OFF action');
  assert.equal(screen.profileReadCount, 4);
  screen.resolveProfile(3, { id: 'user-1', username: 'Current auth result', is_free: false, free_until: null });
  await new Promise(setImmediate);
  screen.cleanup();

  const blurred = loadHomeScreen();
  blurred.render();
  await new Promise(setImmediate);
  blurred.blur();
  blurred.resolveProfile(0, { id: 'user-1', username: 'After blur', is_free: false, free_until: null });
  await new Promise(setImmediate);
  assert.doesNotMatch(JSON.stringify(blurred.render()), /After blur/);
  assert.equal(blurred.profileReadCount, 1, 'blur invalidates the result and prevents queued refresh');
  blurred.cleanup();
});

test('notification settings serialize same-render toggles and use the latest result for the next setting', async () => {
  const screen = loadNotificationSettings();
  try {
    const switches = () => {
      const result = [];
      const visit = node => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'switch') result.push(node);
        for (const child of node.children ?? []) {
          if (Array.isArray(child)) child.forEach(visit);
          else visit(child);
        }
      };
      visit(screen.render());
      return result;
    };
    screen.render();
    await new Promise(setImmediate);
    const [memberFree, chatMessage] = switches();
    memberFree.props.onValueChange(false);
    chatMessage.props.onValueChange(false);
    assert.equal(screen.updates.length, 1, 'only one PATCH may be in flight before rerender');
    screen.updates[0].resolve({ member_free: false, chat_message: true, free_end: true });
    await new Promise(setImmediate);
    const [updatedMemberFree, updatedChatMessage] = switches();
    assert.equal(updatedMemberFree.props.value, false);
    updatedChatMessage.props.onValueChange(false);
    assert.equal(screen.updates.length, 2);
    assert.equal(screen.updates[1].key, 'chat_message');
    assert.equal(screen.updates[1].value, false);
    screen.updates[1].resolve({ member_free: false, chat_message: false, free_end: true });
    await new Promise(setImmediate);
    assert.equal(switches()[1].props.value, false);
  } finally { screen.cleanup(); }
});

test('profile back, cancel and successful save always target the account route', async () => {
  const screen = loadProfileEditor();
  try {
    screen.render();
    await new Promise(setImmediate);
    const find = (type, predicate = () => true) => {
      const visit = node => {
        if (!node || typeof node !== 'object') return;
        if (node.type === type && predicate(node)) return node;
        for (const child of node.children ?? []) {
          const found = Array.isArray(child) ? child.map(visit).find(Boolean) : visit(child);
          if (found) return found;
        }
      };
      return visit(screen.render());
    };
    find('pressable', node => node.props?.accessibilityLabel === 'マイページに戻る').props.onPress();
    assert.equal(screen.replacements.pop(), '/account');
    find('button', node => node.props?.variant === 'outline').props.onPress();
    assert.equal(screen.replacements.pop(), '/account');
    find('button', node => node.props?.loading !== undefined).props.onPress();
    await new Promise(setImmediate);
    screen.resolveSave(); await new Promise(setImmediate);
    assert.equal(screen.replacements.pop(), '/account');
  } finally { screen.cleanup(); }
});

test('profile save completion after blur does not navigate again', async () => {
  const screen = loadProfileEditor();
  try {
    screen.render();
    await new Promise(setImmediate);
    const visit = node => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'button' && node.props?.loading !== undefined) return node;
      for (const child of node.children ?? []) {
        const found = Array.isArray(child) ? child.map(visit).find(Boolean) : visit(child);
        if (found) return found;
      }
    };
    const tree = screen.render();
    const textField = (() => {
      const find = node => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'text-field') return node;
        for (const child of node.children ?? []) {
          const found = Array.isArray(child) ? child.map(find).find(Boolean) : find(child);
          if (found) return found;
        }
      };
      return find(tree);
    })();
    textField.props.onChangeText('  Updated  ');
    visit(screen.render()).props.onPress();
    await new Promise(setImmediate);
    screen.blur(); screen.resolveSave(); await new Promise(setImmediate);
    assert.equal(screen.replacements.length, 0);
    screen.render();
    await new Promise(setImmediate);
    const resumed = screen.render();
    const resumedField = (() => {
      const find = node => {
        if (!node || typeof node !== 'object') return;
        if (node.type === 'text-field') return node;
        for (const child of node.children ?? []) {
          const found = Array.isArray(child) ? child.map(find).find(Boolean) : find(child);
          if (found) return found;
        }
      };
      return find(resumed);
    })();
    assert.equal(screen.profileReads, 2, 'refocus completes a fresh profile read');
    assert.equal(resumedField.props.value, 'Updated', 'fresh rendered state reflects persisted normalized data, not the draft');
  } finally { screen.cleanup(); }
});

test('chat back action targets the group detail route after direct navigation', () => {
  const screen = loadChatScreen();
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'pressable' && node.props?.accessibilityLabel === 'グループに戻る') return node;
    for (const child of node.children ?? []) {
      const found = Array.isArray(child) ? child.map(visit).find(Boolean) : visit(child);
      if (found) return found;
    }
  };
  visit(screen.render()).props.onPress();
  assert.equal(screen.replacements.length, 1);
  assert.equal(screen.replacements[0].pathname, '/groups/[id]');
  assert.equal(screen.replacements[0].params.id, 'group-123');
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

test('bottom navigation remains available on routes without an icon and hides only when explicitly configured', () => {
  const nav = loadBottomNavigation('web', {});
  const exploreBar = nav.render(2);
  assert.notEqual(exploreBar, null);
  assert.match(JSON.stringify(exploreBar), /home-(?:active|inactive)/);
  assert.match(JSON.stringify(exploreBar), /groups-(?:active|inactive)/);
  nav.setRouteOptions({ tabBarStyle: { display: 'none' } });
  assert.equal(nav.render(0), null);
});

test('Web bottom navigation uses semantic links and marks the active destination', () => {
  const nav = loadBottomNavigation('web', {});
  const tree = nav.render(1);
  assert.equal(tree.props.role, 'navigation');
  const links = tree.children[0].children[0].filter(Boolean);
  assert.equal(links.length, 2);
  assert.equal(links[0].type, 'link');
  assert.equal(links[0].props.href, '/home');
  assert.equal(links[0].props['aria-current'], undefined);
  assert.equal(links[1].props.href, '/groups');
  assert.equal(links[1].props['aria-current'], 'page');
  assert.equal(links[1].children[0].props.accessibilityRole, 'link');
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
