import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';
import { apiBaseUrl } from '@/lib/api-url';
import { logoutFlow } from '@/lib/logout';
import { supabase } from '@/lib/supabase';

const options = [
  { label: '30分', minutes: 30 },
  { label: '1時間', minutes: 60 },
  { label: '2時間', minutes: 120 },
  { label: '自動でOFFにしない', minutes: null },
] as const;

export default function TimerSettingsScreen() {
  const router = useRouter();
  const [duration, setDuration] = useState<number | null>(60);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function startAvailability() {
    if (!supabase || isSaving) return;
    setIsSaving(true);
    setError(null);
    try {
      const { data } = await supabase.auth.getSession();
      const base = apiBaseUrl();
      if (!data.session || !base || !await logoutFlow.canUseSession()) throw new Error();
      const response = await fetch(`${base}/profiles/me/is-free`, {
        method: 'PUT', headers: { Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ is_free: true, duration_minutes: duration }),
      });
      if (!response.ok) throw new Error();
      router.replace('/(tabs)/home');
    } catch {
      setError('暇状態を更新できませんでした。もう一度お試しください。');
    } finally { setIsSaving(false); }
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.scroll}>
        <View style={styles.content}>
          <View style={styles.header}>
            <Pressable accessibilityRole="button" accessibilityLabel="ホームに戻る" onPress={() => router.back()} style={styles.back}><Text style={styles.backText}>‹</Text></Pressable>
            <Text style={styles.headerTitle}>暇タイマー設定</Text>
          </View>
          <View style={styles.body}>
            <Text style={styles.title}>「ひま」の終わりも、{ '\n' }おまかせ。</Text>
            <Text style={styles.description}>設定した時間が経つと、自動で暇OFFになります。</Text>
            <View style={styles.options}>
              {options.map(option => {
                const selected = duration === option.minutes;
                return <Pressable key={option.label} disabled={isSaving} accessibilityRole="radio" accessibilityState={{ selected, disabled: isSaving }} onPress={() => setDuration(option.minutes)} style={[styles.option, selected && styles.selectedOption, isSaving && styles.disabledOption]}>
                  <Text style={styles.optionLabel}>{option.label}</Text><Text style={styles.radio}>{selected ? '●' : '○'}</Text>
                </Pressable>;
              })}
            </View>
            {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
            <Button title="この設定で暇ONにする" loading={isSaving} disabled={isSaving} onPress={() => void startAvailability()} />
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
