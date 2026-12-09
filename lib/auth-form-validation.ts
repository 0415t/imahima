import { normalizeDisplayName } from './display-name';

export type AuthFormMode = 'sign-in' | 'sign-up';
export type AuthFormValues = {
  displayName: string;
  email: string;
  password: string;
  passwordConfirmation: string;
};

export function validateAuthForm(mode: AuthFormMode, values: AuthFormValues): string | null {
  if (mode === 'sign-up') {
    try {
      normalizeDisplayName(values.displayName);
    } catch (error) {
      return error instanceof Error ? error.message : '表示名を確認してください。';
    }
  }

  const email = values.email.trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
    return 'メールアドレスを正しく入力してください。';
  }
  if (!values.password) return 'パスワードを入力してください。';
  if (mode === 'sign-up') {
    if (Array.from(values.password).length < 8) return 'パスワードは8文字以上で入力してください。';
    if (values.password !== values.passwordConfirmation) return 'パスワードが一致しません。';
  }
  return null;
}
