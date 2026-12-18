import React, { useState } from 'react';
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { useAuth } from '@/hooks/useAuth';
import { KeyboardAwareScrollViewCompat } from '@/components/KeyboardAwareScrollViewCompat';

// Accounts are created on the AfuChat platform, never in this app.
const REGISTER_URL = 'https://afuchat.com/register';

export default function AccountSheet() {
  const colors = useColors();
  const { user, displayName, signIn, isEmailRegistered, signOut } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [unregistered, setUnregistered] = useState(false);
  const [loading, setLoading] = useState(false);

  if (user) {
    return (
      <View style={[styles.container, { backgroundColor: colors.background }]}>
        <View style={styles.signedInHeader}>
          <Ionicons name="person-circle" size={56} color={colors.foreground} />
          <Text style={[styles.email, { color: colors.foreground }]}>{displayName ?? user.email}</Text>
        </View>
        <Pressable
          onPress={async () => {
            await signOut();
            router.replace('/account');
          }}
          style={[styles.secondaryButton, { borderColor: colors.border }]}
        >
          <Text style={[styles.secondaryButtonText, { color: colors.foreground }]}>Sign out</Text>
        </Pressable>
      </View>
    );
  }

  const submit = async () => {
    setError(null);
    setUnregistered(false);
    if (!email.trim() || !password) {
      setError('Enter your email and password.');
      return;
    }
    setLoading(true);
    try {
      const address = email.trim();
      const { exists } = await isEmailRegistered(address);
      if (exists === false) {
        setUnregistered(true);
        return;
      }
      const { error: authError } = await signIn(address, password);
      if (authError) {
        setError(authError.message);
      } else {
        router.replace('/');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <KeyboardAwareScrollViewCompat
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={styles.content}
      bottomOffset={40}
    >
      <Text style={[styles.title, { color: colors.foreground }]}>Sign in</Text>
      <Text style={[styles.body, { color: colors.mutedForeground }]}>
        Sign in with your AfuChat account to continue using Engagera and keep your conversation history.
      </Text>

      <TextInput
        value={email}
        onChangeText={(value) => {
          setEmail(value);
          setUnregistered(false);
        }}
        placeholder="Email"
        placeholderTextColor={colors.mutedForeground}
        autoCapitalize="none"
        keyboardType="email-address"
        style={[styles.input, { backgroundColor: colors.card, color: colors.foreground, borderColor: colors.border }]}
      />
      <TextInput
        value={password}
        onChangeText={setPassword}
        placeholder="Password"
        placeholderTextColor={colors.mutedForeground}
        secureTextEntry
        style={[styles.input, { backgroundColor: colors.card, color: colors.foreground, borderColor: colors.border }]}
      />

      {error ? <Text style={[styles.error, { color: colors.destructive }]}>{error}</Text> : null}

      {unregistered ? (
        <View style={styles.notice}>
          <Text style={[styles.noticeTitle, { color: colors.foreground }]}>
            This email isn't registered yet
          </Text>
          <Text style={[styles.noticeBody, { color: colors.mutedForeground }]}>
            Engagera accounts are created on AfuChat. Register there first, then sign in here.
          </Text>
          <Pressable
            onPress={() => Linking.openURL(REGISTER_URL)}
            style={[styles.primaryButton, { backgroundColor: colors.primary }]}
          >
            <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>
              Register on AfuChat
            </Text>
          </Pressable>
        </View>
      ) : null}

      <Pressable
        onPress={submit}
        disabled={loading}
        style={[styles.primaryButton, { backgroundColor: colors.primary }]}
      >
        {loading ? (
          <ActivityIndicator color={colors.primaryForeground} />
        ) : (
          <Text style={[styles.primaryButtonText, { color: colors.primaryForeground }]}>
            Sign in
          </Text>
        )}
      </Pressable>

      <Pressable onPress={() => Linking.openURL(REGISTER_URL)} style={styles.switchModeBtn}>
        <Text style={[styles.switchModeText, { color: colors.mutedForeground }]}>
          No account yet?{' '}
          <Text style={{ color: colors.foreground, fontWeight: '600' }}>Create one on AfuChat</Text>
        </Text>
      </Pressable>

    </KeyboardAwareScrollViewCompat>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 24, paddingTop: 32, gap: 12 },
  title: { fontSize: 24, fontFamily: 'Inter_700Bold', letterSpacing: -0.3 },
  body: { fontSize: 13, lineHeight: 19, marginBottom: 8, fontFamily: 'Inter_400Regular' },
  input: {
    height: 52,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 20,
    fontSize: 16,
    fontFamily: 'Inter_400Regular',
  },
  error: { fontSize: 12, fontFamily: 'Inter_500Medium' },
  notice: { gap: 8 },
  noticeTitle: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  noticeBody: { fontSize: 12, lineHeight: 18, fontFamily: 'Inter_400Regular' },
  primaryButton: {
    height: 52,
    borderRadius: 999,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  primaryButtonText: { fontSize: 16, fontFamily: 'Inter_700Bold', letterSpacing: -0.1 },
  switchModeBtn: { alignItems: 'center', marginTop: 8 },
  switchModeText: { fontSize: 13, fontFamily: 'Inter_400Regular' },
  signedInHeader: { alignItems: 'center', gap: 10, marginTop: 48, marginBottom: 32 },
  email: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
  secondaryButton: {
    marginHorizontal: 24,
    height: 52,
    borderRadius: 999,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
});
