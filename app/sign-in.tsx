import { useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';

import { Button } from '@/components/ui/button';
import { TextField } from '@/components/ui/text-field';
import { DesignTokens } from '@/constants/design-tokens';
import { signInUser, signUpUser } from '@/lib/auth';
import { validateAuthForm } from '@/lib/auth-form-validation';
import { createOperationLock } from '@/lib/operation-lock';
import {
  getStartupDiagnosticCode,
  getStartupDiagnosticReport,
  type DeviceKeyDiagnosticReport,
  type StartupDiagnosticCode,
} from '@/lib/startup-diagnostics';

export default function SignInScreen() {
  const router = useRouter();
  const [isSignUp, setIsSignUp] = useState(false);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [passwordConfirmation, setPasswordConfirmation] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [diagnosticCode, setDiagnosticCode] = useState<StartupDiagnosticCode | undefined>();
  const [diagnosticReport, setDiagnosticReport] = useState<DeviceKeyDiagnosticReport | undefined>();
  const submitLock = useRef(createOperationLock());

  function showAuthError(error: Error) {
    const code = getStartupDiagnosticCode(error);
    if (code) {
      setDiagnosticCode(code);
      setDiagnosticReport(getStartupDiagnosticReport(error));
      setErrorMessage('端末の安全な認証を確認できませんでした。');
      return;
    }
    setDiagnosticCode(undefined);
    setDiagnosticReport(undefined);
    setErrorMessage(error.message);
  }

  async function handleSubmit() {
    const submittingSignUp = isSignUp;
    const validationError = validateAuthForm(submittingSignUp ? 'sign-up' : 'sign-in', {
      displayName, email, password, passwordConfirmation,
    });
    if (validationError) {
      setErrorMessage(validationError);
      return;
    }

    if (!submitLock.current.acquire()) return;
    setIsSubmitting(true);
    setErrorMessage(null);
    setDiagnosticCode(undefined);
    setDiagnosticReport(undefined);
    try {
      if (submittingSignUp) {
        const { user, session, error } = await signUpUser(email.trim(), password, displayName);
        if (error) showAuthError(error);
        else if (!user) setErrorMessage('アカウントを作成できませんでした。入力内容を確認してください。');
        else if (session) router.replace('/(tabs)/home');
        else router.replace('/email-confirmation');
      } else {
        const { session, error } = await signInUser(email.trim(), password);
        if (error) showAuthError(error);
        else if (!session) setErrorMessage('ログインセッションを取得できませんでした。もう一度お試しください。');
      }
    } catch (error: unknown) {
      showAuthError(error instanceof Error ? error : new Error('Authentication failed.'));
    } finally {
      submitLock.current.release();
      setIsSubmitting(false);
    }
  }

  function changeMode(next: boolean) {
    if (submitLock.current.isLocked()) return;
    setIsSignUp(next);
    setErrorMessage(null);
    setDiagnosticCode(undefined);
    setDiagnosticReport(undefined);
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right']} style={styles.safeArea}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.keyboard}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={styles.content}>
            {isSignUp ? (
              <View style={styles.header}>
                <Pressable accessibilityRole="button" accessibilityLabel="ログインに戻る" onPress={() => changeMode(false)} style={styles.back}>
                  <Text style={styles.backText}>‹</Text>
                </Pressable>
                <Text style={styles.headerTitle}>新規登録</Text>
              </View>
            ) : (
              <View style={styles.brand}>
                <Text style={styles.brandName}>imahima</Text>
                <Text style={styles.tagline}>いま、ひま？{'\n'}からはじまる{'\n'}これ、から。</Text>
                <Text style={styles.brandCaption}>友達の「ひま」と、あなたの「ひま」をつなごう。</Text>
              </View>
            )}

            {isSignUp ? <Text style={styles.signupHeading}>あなたの「ひま」を{'\n'}友達に届けよう。</Text> : null}

            <View style={styles.form}>
              {isSignUp ? (
                <Field label="表示名（必須・1〜30文字）" value={displayName} onChangeText={setDisplayName}
                  placeholder="表示名を入力" autoCapitalize="words" returnKeyType="next" />
              ) : null}
              <Field label="メールアドレス" value={email} onChangeText={setEmail}
                placeholder="メールアドレスを入力(例:imahima@login.com)" keyboardType="email-address"
                autoCapitalize="none" autoComplete="email" textContentType="emailAddress" returnKeyType="next" />
              <Field label="パスワード" value={password} onChangeText={setPassword}
                placeholder={isSignUp ? 'パスワードを入力(8文字以上)' : 'パスワードを入力'} secureTextEntry
                autoCapitalize="none" autoComplete={isSignUp ? 'new-password' : 'current-password'}
                textContentType={isSignUp ? 'newPassword' : 'password'} returnKeyType={isSignUp ? 'next' : 'go'}
                onSubmitEditing={() => { if (!isSignUp) void handleSubmit(); }} />
              {isSignUp ? <Field label="パスワード（確認）" value={passwordConfirmation} onChangeText={setPasswordConfirmation}
                placeholder="同じものを入力" secureTextEntry autoCapitalize="none" autoComplete="new-password"
                textContentType="newPassword" returnKeyType="go" onSubmitEditing={() => void handleSubmit()} /> : null}

              {errorMessage ? <Text accessibilityRole="alert" style={styles.error}>{errorMessage}</Text> : null}
              {diagnosticCode ? <Text>診断コード: {diagnosticCode}</Text> : null}
              {diagnosticReport ? <View>
                <Text>device diagnostics ({diagnosticReport.phase})</Text>
                <Text>native identity: {diagnosticReport.nativeStatus} ({diagnosticReport.nativeCode})</Text>
                {diagnosticReport.checks.map(check => <Text key={check.name}>
                  {check.name}: {check.status} ({check.code})
                </Text>)}
              </View> : null}
              <Button title={isSignUp ? '登録する' : 'ログイン'} loading={isSubmitting} disabled={isSubmitting}
                onPress={() => void handleSubmit()} />

              {isSignUp ? (
                <Button title="アカウントをお持ちの方" variant="outline" disabled={isSubmitting} onPress={() => changeMode(false)} />
              ) : (
                <View style={styles.loginFooter}>
                  <Text style={styles.footerText}>はじめての方はこちら</Text>
                  <Button title="新規登録" variant="outline" disabled={isSubmitting} onPress={() => changeMode(true)} />
                </View>
              )}
            </View>
          </View>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

type FieldProps = React.ComponentProps<typeof TextField> & { label: string };
function Field({ label, style, ...props }: FieldProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextField style={style} accessibilityLabel={label} {...props} />
    </View>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: '#f7f9f6' },
  keyboard: { flex: 1 },
  scroll: { flexGrow: 1 },
  content: { width: '100%', maxWidth: 430, alignSelf: 'center', paddingHorizontal: 24, paddingBottom: 28 },
  brand: { paddingTop: 22, paddingBottom: 16, gap: 8 },
  brandName: { color: DesignTokens.colors.primary, fontSize: 42, lineHeight: 54, fontWeight: '800', letterSpacing: -2 },
  tagline: { color: DesignTokens.colors.text, fontSize: 32, lineHeight: 50, fontWeight: '800' },
  brandCaption: { color: DesignTokens.colors.muted, fontSize: 13, lineHeight: 20, marginTop: 4 },
  header: { height: 64, flexDirection: 'row', alignItems: 'center', gap: 12 },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  backText: { color: DesignTokens.colors.text, fontSize: 30, lineHeight: 38 },
  headerTitle: { color: DesignTokens.colors.text, fontSize: 17, fontWeight: '700' },
  signupHeading: { color: DesignTokens.colors.text, fontSize: 25, lineHeight: 39, fontWeight: '700', paddingTop: 12, paddingBottom: 2 },
  form: { gap: 16 },
  field: { gap: 7 },
  label: { color: DesignTokens.colors.text, fontSize: 12, lineHeight: 19, fontWeight: '700' },
  error: { color: DesignTokens.colors.danger, backgroundColor: DesignTokens.colors.dangerBackground, padding: 10, borderRadius: 12 },
  loginFooter: { gap: 8, marginTop: 4 },
  footerText: { color: DesignTokens.colors.muted, fontSize: 12, lineHeight: 18 },
});
