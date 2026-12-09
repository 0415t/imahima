import { useCallback, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { DesignTokens } from '@/constants/design-tokens';
import { apiBaseUrl } from '@/lib/api-url';
import { logoutFlow } from '@/lib/logout';
import { getSharedOperationLock } from '@/lib/operation-lock';
import { supabase } from '@/lib/supabase';

const options = [
  { label: '30分', minutes: 30 },
  { label: '1時間', minutes: 60 },
  { label: '2時間', minutes: 120 },
  { label: '自動でOFFにしない', minutes: null },
  { label: '任意の時間', minutes: 'custom' },
] as const;
const availabilityOperationLock = getSharedOperationLock('availability:update');

function parseCustomMinutes(value: string) {
  const normalized = value.trim();
  if (!/^\d+$/.test(normalized)) return undefined;
  const minutes = Number(normalized);
  return Number.isSafeInteger(minutes) && minutes >= 1 && minutes <= 1440 ? minutes : undefined;
}

export default function TimerSettingsScreen() {
  const router = useRouter();
  const [duration, setDuration] = useState<number | null>(60);
  const [customDuration, setCustomDuration] = useState('');
  const [customSelected, setCustomSelected] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const focused = useRef(false);
  const focusGeneration = useRef(0);

  useFocusEffect(useCallback(() => {
    const generation = ++focusGeneration.current;
    focused.current = true;
    const unsubscribe = availabilityOperationLock.subscribe(() => setIsSaving(availabilityOperationLock.isLocked()));
    setIsSaving(availabilityOperationLock.isLocked());
    return () => { focused.current = false; focusGeneration.current = generation + 1; unsubscribe(); };
  }, []));

  async function startAvailability() {
    if (!supabase || !availabilityOperationLock.acquire()) return;
    const revision = logoutFlow.revision();
    const generation = focusGeneration.current;
    const isCurrent = () => focused.current && generation === focusGeneration.current && revision === logoutFlow.revision();
    const selectedDuration = customSelected ? parseCustomMinutes(customDuration) : duration;
    if (selectedDuration === undefined) {
      setError('時間は1〜1440分の整数で入力してください。');
      availabilityOperationLock.release();
      return;
    }
    setIsSaving(true);
    setError(null);
    setNotice(null);
    const requestedAt = Date.now();
    try {
      const { data } = await supabase.auth.getSession();
      const base = apiBaseUrl();
      if (!data.session || !base || revision !== logoutFlow.revision() || !await logoutFlow.canUseSession() || revision !== logoutFlow.revision()) throw new Error();
      const response = await fetch(`${base}/profiles/me/is-free`, {
        method: 'PUT', headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_free: true, duration_minutes: selectedDuration }),
      });
      if (!response.ok) throw new Error();
      const result = await response.json() as { is_free?: unknown; free_until?: unknown };
      const expectedUntil = selectedDuration === null ? null : requestedAt + selectedDuration * 60_000;
      const actualUntil = typeof result.free_until === 'string' ? Date.parse(result.free_until) : result.free_until === null ? null : NaN;
      const applied = result.is_free === true && (expectedUntil === null
        ? actualUntil === null
        : typeof actualUntil === 'number' && Number.isFinite(actualUntil) && Math.abs(actualUntil - expectedUntil) <= 60_000);
      if (isCurrent()) {
        if (applied) router.replace('/(tabs)/home');
        else setNotice('現在の暇タイマーが維持されたため、選択した時間は適用されませんでした。ホーム画面で残り時間をご確認ください。');
      }
    } catch {
      if (isCurrent()) setError('暇状態を更新できませんでした。もう一度お試しください。');
    } finally {
      availabilityOperationLock.release();
    }
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.content}>
          <View style={styles.header}>
            <Pressable accessibilityRole="button" accessibilityLabel="ホームに戻る" disabled={isSaving || availabilityOperationLock.isLocked()} onPress={() => router.back()} style={styles.back}><Text style={styles.backText}>‹</Text></Pressable>
            <Text style={styles.headerTitle}>暇タイマー設定</Text>
          </View>
          <View style={styles.body}>
            <Text style={styles.title}>「ひま」の終わりも、{ '\n' }おまかせ。</Text>
            <Text style={styles.description}>設定した時間が経つと、自動で暇OFFになります。</Text>
            <View style={styles.options}>
              {options.map(option => {
                const isCustomOption = option.minutes === 'custom';
                const selected = isCustomOption ? customSelected : !customSelected && duration === option.minutes;
                const disabled = isSaving || availabilityOperationLock.isLocked();
                return <Pressable key={option.label} disabled={disabled} accessibilityRole="radio" accessibilityLabel={option.label} accessibilityState={{ selected, disabled }} onPress={() => {
                  if (isCustomOption) setCustomSelected(true);
                  else { setCustomSelected(false); setDuration(option.minutes); }
                }} style={[styles.option, selected && styles.selectedOption, disabled && styles.disabledOption]}>
                  <Text style={styles.optionLabel}>{option.label}</Text><Text style={styles.radio}>{selected ? '●' : '○'}</Text>
                </Pressable>;
              })}
            </View>
            {customSelected ? <>
              <TextField accessibilityLabel="任意の時間（分）" keyboardType="number-pad" value={customDuration} onChangeText={setCustomDuration} editable={!isSaving && !availabilityOperationLock.isLocked()} maxLength={4} placeholder="1〜1440分" />
              <Text style={styles.description}>1〜1440分の整数で入力してください。</Text>
            </> : null}
            {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
            {notice ? <Text accessibilityRole="alert" style={styles.error}>{notice}</Text> : null}
            <Button title="この設定で暇ONにする" loading={isSaving} disabled={isSaving || availabilityOperationLock.isLocked()} onPress={() => void startAvailability()} />
          </View>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f7f9f6' }, scroll: { flexGrow: 1 },
  content: { width: '100%', maxWidth: 430, flex: 1, alignSelf: 'center', paddingHorizontal: 24 },
  header: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12 },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }, backText: { color: DesignTokens.colors.text, fontSize: 30 },
  headerTitle: { color: DesignTokens.colors.text, fontSize: 18, fontWeight: '700' },
  body: { gap: 18, paddingTop: 12, paddingBottom: 24 }, title: { color: DesignTokens.colors.text, fontSize: 25, lineHeight: 38, fontWeight: '700' },
  description: { color: DesignTokens.colors.muted, fontSize: 13, lineHeight: 20 },
  options: { padding: 8, gap: 4, borderRadius: 20, backgroundColor: DesignTokens.colors.surface, borderWidth: 1, borderColor: DesignTokens.colors.border },
  option: { minHeight: 54, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, borderRadius: 12 },
  selectedOption: { backgroundColor: DesignTokens.colors.secondary }, disabledOption: { opacity: 0.6 }, optionLabel: { flex: 1, color: DesignTokens.colors.text, fontSize: 15, fontWeight: '700' },
  radio: { color: DesignTokens.colors.primary, fontSize: 18 }, error: { color: DesignTokens.colors.danger, padding: 10, backgroundColor: DesignTokens.colors.dangerBackground, borderRadius: 12 },
});
