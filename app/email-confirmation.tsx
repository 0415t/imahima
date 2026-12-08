import { useRouter } from 'expo-router';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Button } from '@/components/ui/button';
import { DesignTokens } from '@/constants/design-tokens';

export default function EmailConfirmationScreen() {
  const router = useRouter();
  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
      <View style={styles.content}>
        <View style={styles.header}>
          <Button title="‹" variant="outline" accessibilityLabel="ログインに戻る" onPress={() => router.replace('/sign-in')} style={styles.back} />
          <Text style={styles.headerTitle}>メール認証待ち</Text>
        </View>
        <View style={styles.body}>
          <Text style={styles.title}>確認メールを{'\n'}ご確認ください。</Text>
          <Text style={styles.description}>登録したメールアドレスに確認メールを送信しました。メール内のリンクで認証を完了してから、ログインしてください。</Text>
          <Button title="ログインに戻る" onPress={() => router.replace('/sign-in')} />
        </View>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f7f9f6' },
  content: { width: '100%', maxWidth: 430, alignSelf: 'center', flex: 1, paddingHorizontal: 24 },
  header: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: 12 },
  back: { width: 44, minHeight: 44, paddingHorizontal: 0, borderWidth: 0, backgroundColor: 'transparent' },
  headerTitle: { color: DesignTokens.colors.text, fontSize: 17, fontWeight: '700' },
  body: { gap: 14, paddingTop: 12 },
  title: { color: DesignTokens.colors.text, fontSize: 25, lineHeight: 39, fontWeight: '700', marginBottom: 4 },
  description: { color: DesignTokens.colors.muted, fontSize: 11, lineHeight: 17 },
});
