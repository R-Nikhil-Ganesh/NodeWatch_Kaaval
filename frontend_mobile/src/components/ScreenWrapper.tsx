import React from 'react';
import { 
  KeyboardAvoidingView, 
  Platform, 
  StatusBar, 
  StyleSheet, 
  View, 
  StyleProp,
  ViewStyle 
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { COLORS } from '../constants/theme';

interface Props {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** Set false when the screen handles the keyboard itself (e.g. AuthScreen). */
  avoidKeyboard?: boolean;
}

export default function ScreenWrapper({ children, style, avoidKeyboard = true }: Props) {
  const content = (
    <View style={[styles.container, style]}>
      {children}
    </View>
  );

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar barStyle="light-content" />
      {Platform.OS === 'web' || !avoidKeyboard ? (
        content
      ) : (
        <KeyboardAvoidingView
          // 'padding' on both platforms: Android is edge-to-edge in SDK 58, so the
          // window no longer resizes for the keyboard and 'height' doesn't lift the form.
          behavior="padding"
          style={styles.keyboardAvoid}
        >
          {content}
        </KeyboardAvoidingView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: COLORS.background,
    paddingTop: Platform.OS === 'android' ? StatusBar.currentHeight : 0,
    width: '100%',
    minHeight: '100%',
  },
  keyboardAvoid: {
    flex: 1,
    width: '100%',
  },
  container: {
    flex: 1,
    paddingHorizontal: 20,
    backgroundColor: COLORS.background,
    width: '100%',
    minHeight: '100%',
  },
});