/**
 * The application root.
 *
 * It composes the provider ring the whole app needs — gesture handling, safe
 * areas, the keyboard bridge, the DI runtime and the design theme — and the
 * native stack navigator with its four destinations. Every screen draws its own
 * header, so the navigator's native header is off everywhere; the host editor
 * still presents as a form sheet.
 *
 * The appearance comes from the runtime (`useRuntimeThemeMode`): the device OLED
 * override wins, otherwise the active host's own `ui-theme` preference is
 * followed, and `system` remains a real value the theme provider resolves.
 */

import { useMemo, type ReactElement } from 'react'
import { StyleSheet } from 'react-native'
import { NavigationContainer, DarkTheme, DefaultTheme, type Theme } from '@react-navigation/native'
import {
  createNativeStackNavigator,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { SafeAreaProvider } from 'react-native-safe-area-context'

import {
  DshRuntimeProvider,
  useRuntimeThemeMode,
  type RootStackParamList,
} from './runtime'
import { ErrorLogViewerScreen, HostEditorScreen, SettingsScreen } from './screens'
import { ShellRoot } from './shell'
import { DshThemeProvider, useDshTheme } from './theme'

/** The typed native stack the app registers. */
const Stack = createNativeStackNavigator<RootStackParamList>()

/**
 * Render the application root.
 *
 * @returns the fully composed app.
 */
export default function App(): ReactElement {
  return (
    <GestureHandlerRootView style={styles.root}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <DshRuntimeProvider>
            <ThemedApplication />
          </DshRuntimeProvider>
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}

/**
 * Resolve the runtime appearance and supply the palette to the app tree.
 *
 * @returns the theme provider over the navigator.
 */
function ThemedApplication(): ReactElement {
  const mode = useRuntimeThemeMode()
  return (
    <DshThemeProvider mode={mode}>
      <ApplicationNavigator />
    </DshThemeProvider>
  )
}

/**
 * The navigation graph: shell, settings, host editor and error logs.
 *
 * @returns the navigator inside its container.
 */
function ApplicationNavigator(): ReactElement {
  const { palette, resolvedMode } = useDshTheme()

  const navigationTheme = useMemo<Theme>(() => {
    const base = resolvedMode === 'light' ? DefaultTheme : DarkTheme
    return {
      ...base,
      colors: {
        ...base.colors,
        background: palette.bgBase,
        card: palette.bgBase,
        text: palette.labelPrimary,
        border: palette.borderL2,
        primary: palette.stateBusinessPrimary,
        notification: palette.stateWarnPrimary,
      },
    }
  }, [palette, resolvedMode])

  return (
    <NavigationContainer theme={navigationTheme}>
      <Stack.Navigator
        initialRouteName="Shell"
        screenOptions={{
          headerShown: false,
          contentStyle: { backgroundColor: palette.bgBase },
        }}
      >
        <Stack.Screen name="Shell" component={ShellRoute} />
        <Stack.Screen name="Settings" component={SettingsScreen} />
        <Stack.Screen
          name="HostEditor"
          component={HostEditorScreen}
          options={{ presentation: 'formSheet' }}
        />
        <Stack.Screen name="ErrorLogs" component={ErrorLogViewerScreen} />
      </Stack.Navigator>
    </NavigationContainer>
  )
}

/**
 * The shell destination: the WebView shell plus the navigation action its
 * drawer orb and empty state need.
 *
 * @param props - the stack screen props.
 * @returns the shell root.
 */
function ShellRoute({
  navigation,
}: NativeStackScreenProps<RootStackParamList, 'Shell'>): ReactElement {
  return <ShellRoot onOpenSettings={() => navigation.navigate('Settings')} />
}

/** The root needs no styling beyond filling the window. */
const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
})
