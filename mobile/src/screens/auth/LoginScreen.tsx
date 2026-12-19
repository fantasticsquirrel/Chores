import { colors } from "../../styles/colors";
import { StatusBar } from "expo-status-bar";
import { useEffect, useState } from "react";
import {
  Linking,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";

import { ActionButton } from "../../components/ActionButton";
import { FieldLabel } from "../../components/FieldLabel";
import { InlineNotice } from "../../components/InlineNotice";
import { SafeAreaScreen } from "../../components/SafeAreaScreen";
import type {
  ChildLoginInput,
  ParentLoginInput,
} from "../../hooks/useSessionBootstrap";
import { authStyles } from "../../features/auth/styles";
import { formStyles } from "../../styles/forms";
import { formatError } from "../../utils/format";

type LoginMode = "parent" | "child";

// Keep recovery in the hardened browser route: native apps never receive or
// retain reset capabilities, and the endpoint is intentionally not configurable.
const PARENT_PASSWORD_RECOVERY_URL = "https://family.multihost.ing/chore/forgot-password";
const HOUSEHOLD_REGISTRATION_URL = "https://family.multihost.ing/chore/register";

export function LoginScreen({
  apiBaseUrl,
  bootstrapError,
  onChildLogin,
  onParentLogin,
  onOpenCalendarDisplay,
}: {
  apiBaseUrl: string;
  bootstrapError: string | null;
  onChildLogin: (input: ChildLoginInput) => Promise<void>;
  onParentLogin: (input: ParentLoginInput) => Promise<void>;
  onOpenCalendarDisplay?: () => void;
}) {
  const [mode, setMode] = useState<LoginMode>("parent");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [childParentEmail, setChildParentEmail] = useState("");
  const [childName, setChildName] = useState("");
  const [childPassword, setChildPassword] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(bootstrapError);

  useEffect(() => {
    setError(bootstrapError);
  }, [bootstrapError]);

  async function submitLogin() {
    setLoading(true);
    setError(null);
    try {
      if (mode === "parent") {
        await onParentLogin({ email, password });
        setPassword("");
      } else {
        await onChildLogin({
          parentEmail: childParentEmail,
          childName,
          password: childPassword,
        });
        setChildPassword("");
      }
    } catch (loginError) {
      setError(`Could not sign in: ${formatError(loginError)}`);
    } finally {
      setLoading(false);
    }
  }

  const canSubmit =
    mode === "parent"
      ? email.trim().length > 0 && password.length > 0 && !loading
      : childParentEmail.trim().length > 0 &&
        childName.trim().length > 0 &&
        childPassword.length > 0 &&
        !loading;

  async function openPublicPage(url: string): Promise<void> {
    setError(null);
    try {
      await Linking.openURL(url);
    } catch {
      setError("Could not open the browser. Please try again.");
    }
  }

  return (
    <SafeAreaScreen>
      <StatusBar style="dark" />
      <ScrollView
        contentContainerStyle={authStyles.loginContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={authStyles.loginCard}>
          <Text style={authStyles.loginTitle}>Family Manager</Text>
          <Text style={authStyles.loginSubtitle}>
            Parents use their email or legacy username and password. Kids can
            use a parent email or legacy username, their child name, and their
            child password.
          </Text>
          {onOpenCalendarDisplay ? (
            <ActionButton
              label="Open paired calendar display"
              onPress={onOpenCalendarDisplay}
              variant="secondary"
            />
          ) : null}
          <View style={authStyles.loginModeSwitch}>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: mode === "parent" }}
              disabled={loading}
              onPress={() => {
                setMode("parent");
                setError(null);
              }}
              style={[
                authStyles.loginModeButton,
                mode === "parent" ? authStyles.loginModeButtonActive : null,
              ]}
            >
              <Text
                style={[
                  authStyles.loginModeButtonText,
                  mode === "parent" ? authStyles.loginModeButtonTextActive : null,
                ]}
              >
                Parent
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ selected: mode === "child" }}
              disabled={loading}
              onPress={() => {
                setMode("child");
                setError(null);
              }}
              style={[
                authStyles.loginModeButton,
                mode === "child" ? authStyles.loginModeButtonActive : null,
              ]}
            >
              <Text
                style={[
                  authStyles.loginModeButtonText,
                  mode === "child" ? authStyles.loginModeButtonTextActive : null,
                ]}
              >
                Child
              </Text>
            </Pressable>
          </View>
          <View style={authStyles.apiBasePanel}>
            <Text style={authStyles.apiBaseLabel}>API</Text>
            <Text style={authStyles.apiBaseValue} numberOfLines={2}>
              {apiBaseUrl}
            </Text>
          </View>
          {mode === "parent" ? (
            <>
              <FieldLabel label="Email or Username" />
              <TextInput
                accessibilityLabel="Email or Username"
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={(value) => {
                  setEmail(value);
                  setError(null);
                }}
                placeholder="Email or legacy username"
                placeholderTextColor={colors.textSubtle}
                style={formStyles.input}
                textContentType="username"
                value={email}
              />
              <FieldLabel label="Password" />
              <TextInput
                accessibilityLabel="Password"
                onChangeText={(value) => {
                  setPassword(value);
                  setError(null);
                }}
                placeholder="Password"
                placeholderTextColor={colors.textSubtle}
                secureTextEntry
                style={formStyles.input}
                textContentType="password"
                value={password}
              />
              <Pressable
                accessibilityRole="button"
                disabled={loading}
                onPress={() => {
                  void openPublicPage(PARENT_PASSWORD_RECOVERY_URL);
                }}
                style={({ pressed }) => [
                  authStyles.recoveryLink,
                  pressed ? authStyles.recoveryLinkPressed : null,
                ]}
              >
                <Text style={authStyles.recoveryLinkText}>Forgot password?</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={loading}
                onPress={() => { void openPublicPage(HOUSEHOLD_REGISTRATION_URL); }}
                style={authStyles.recoveryLink}
              >
                <Text style={authStyles.recoveryLinkText}>Create household account</Text>
              </Pressable>
              <Text style={authStyles.recoveryGuidance}>
                Account creation and email verification open in your browser.
              </Text>
            </>
          ) : (
            <>
              <FieldLabel label="Parent Email or Username" />
              <TextInput
                accessibilityLabel="Parent Email or Username"
                autoCapitalize="none"
                autoCorrect={false}
                onChangeText={(value) => {
                  setChildParentEmail(value);
                  setError(null);
                }}
                placeholder="Parent email or legacy username"
                placeholderTextColor={colors.textSubtle}
                style={formStyles.input}
                textContentType="username"
                value={childParentEmail}
              />
              <FieldLabel label="Child Name" />
              <TextInput
                accessibilityLabel="Child Name"
                autoCapitalize="words"
                autoCorrect={false}
                onChangeText={(value) => {
                  setChildName(value);
                  setError(null);
                }}
                placeholder="Enter child name"
                placeholderTextColor={colors.textSubtle}
                style={formStyles.input}
                textContentType="username"
                value={childName}
              />
              <Text style={authStyles.recoveryGuidance}>
                Ask a parent for help resetting your password.
              </Text>
              <FieldLabel label="Child Password" />
              <TextInput
                accessibilityLabel="Child Password"
                onChangeText={(value) => {
                  setChildPassword(value);
                  setError(null);
                }}
                placeholder="Password"
                placeholderTextColor={colors.textSubtle}
                secureTextEntry
                style={formStyles.input}
                textContentType="password"
                value={childPassword}
              />
            </>
          )}
          {error !== null ? (
            <InlineNotice tone="error" message={error} />
          ) : null}
          <ActionButton
            disabled={!canSubmit}
            label={loading ? "Signing in..." : "Sign in"}
            onPress={submitLogin}
          />
        </View>
      </ScrollView>
    </SafeAreaScreen>
  );
}
