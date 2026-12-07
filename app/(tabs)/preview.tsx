import { useState } from 'react';

import { GroupCard } from '@/components/groups/group-card';
import { ScreenLayout } from '@/components/screen-layout';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { TextField } from '@/components/ui/text-field';
import { Redirect } from 'expo-router';

export default function UiKitPreview() {
  const [offSwitchEnabled, setOffSwitchEnabled] = useState(false);
  const [onSwitchEnabled, setOnSwitchEnabled] = useState(true);
  if (!__DEV__) return <Redirect href="/(tabs)/home" />;

  return (
    <ScreenLayout title="imahima / UI kit" subtitle="8px spacing · 16px radius · 390 × 844">
      <Button title="ボタン" />
      <Button title="ボタン" variant="secondary" />
      <Button title="ボタン" variant="outline" />
      <Button title="ボタン" variant="danger" />
      <TextField placeholder="入力してください" />
      <Switch accessibilityLabel="通知設定" value={offSwitchEnabled} onValueChange={setOffSwitchEnabled} />
      <Switch accessibilityLabel="通知設定（ON）" value={onSwitchEnabled} onValueChange={setOnSwitchEnabled} />
      <GroupCard title="いつメン" subtitle="3人が暇 · メンバー8人" />
    </ScreenLayout>
  );
}
