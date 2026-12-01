import { useRouter } from 'expo-router';
import { Pressable, StyleSheet } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { useEntryAuth } from '@/lib/entry-auth';

// RootLayout exposes this public entry on web only.
export default function LandingScreen() {
  const router = useRouter();
  const { destination, retry, message, retryHint } = useEntryAuth();

  return (
    <ThemedView style={styles.container}>
      <ThemedText type="title">imahima</ThemedText>
      {message ? <ThemedText accessibilityRole="alert">{message}</ThemedText> : null}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !destination && !retry }}
        accessibilityHint={retryHint}
        disabled={!destination && !retry}
        style={[styles.button, !destination && !retry && styles.disabled]}
        onPress={() => {
          if (retry) retry();
          else if (destination) router.push(destination);
        }}
      >
        <ThemedText lightColor="#ffffff" darkColor="#ffffff">{retry ? '再試行' : 'Web版はこちら'}</ThemedText>
      </Pressable>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 24,
    padding: 24,
  },
  button: {
    backgroundColor: '#11181C',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 8,
  },
  disabled: {
    opacity: 0.45,
  },
});
