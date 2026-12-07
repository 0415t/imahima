import { useState } from 'react';

import { GroupCard } from '@/components/groups/group-card';
import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { TextField } from '@/components/ui/text-field';
import { Redirect } from 'expo-router';

export default function UiKitPreview() {
  const [enabled, setEnabled] = useState(false);
  if (!__DEV__) return <Redirect href="/(tabs)/home" />;

  return (
    <ScreenLayout title="imahima / UI kit" subtitle="8px spacing · 16px radius · 390 × 844">
      <Button title="ボタン" />
      <Button title="ボタン" variant="secondary" />
      <Button title="ボタン" variant="outline" />
      <Button title="ボタン" variant="danger" />
      <TextField placeholder="入力してください" />
      <Switch accessibilityLabel="通知設定" value={enabled} onValueChange={setEnabled} />
      <Switch accessibilityLabel="通知設定（ON）" value onValueChange={setEnabled} />
      <GroupCard title="いつメン" subtitle="3人が暇 · メンバー8人" />
    </ScreenLayout>
  );
}
