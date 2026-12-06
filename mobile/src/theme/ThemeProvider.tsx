/**
 * The theme context and the provider the app tree wears.
 *
 * The provider turns the stored `ThemeMode` plus the device appearance into a
 * palette, and mirrors the platform's reduced-motion accessibility flag so
 * every consumer can shorten or drop an animation from one place. It owns no
 * persistence: the app's settings layer stores the mode and passes it in.
 */

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AccessibilityInfo, useColorScheme } from 'react-native';

import {
  paletteForTheme,
  resolveThemeMode,
  type DshPalette,
  type ResolvedThemeMode,
  type ThemeMode,
} from './theme';

/** What `useDshTheme()` exposes. */
export interface DshThemeContextValue {
  /** The appearance the app asked for, including `system`. */
  readonly mode: ThemeMode;
  /** The appearance actually painted; `system` is resolved here. */
  readonly resolvedMode: ResolvedThemeMode;
  /** The active palette. */
  readonly palette: DshPalette;
  /** Whether the platform asks for reduced motion. Always a boolean. */
  readonly reducedMotion: boolean;
}

const DshThemeContext = createContext<DshThemeContextValue | null>(null);

/** Props for {@link DshThemeProvider}. */
export interface DshThemeProviderProps {
  /** The stored appearance; defaults to following the device. */
  readonly mode?: ThemeMode;
  readonly children: ReactNode;
}

/**
 * Resolves the appearance and supplies the palette plus reduced motion to the
 * subtree.
 *
 * The reduced-motion value starts false, reads the accessibility setting once
 * on mount, and follows `reduceMotionChanged` afterwards. A host without the
 * accessibility module — a unit test, a headless renderer — keeps the false
 * default instead of failing the tree.
 *
 * @param props - The requested mode and the subtree.
 * @returns The provider element.
 */
export function DshThemeProvider({ mode = 'system', children }: DshThemeProviderProps): ReactElement {
  const systemScheme = useColorScheme();
  const [reducedMotion, setReducedMotion] = useState(false);

  useEffect(() => {
    let active = true;
    try {
      void AccessibilityInfo.isReduceMotionEnabled()
        .then((enabled) => {
          if (active) setReducedMotion(enabled);
        })
        .catch(() => {
          // The host has no reduced-motion answer; the false default stands.
        });
    } catch {
      // A test or headless host may not implement the accessibility module.
    }

    let subscription: { remove: () => void } | undefined;
    try {
      subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (enabled) => {
        if (active) setReducedMotion(enabled);
      });
    } catch {
      // The module has no event emitter on this host; the initial read stands.
    }

    return () => {
      active = false;
      subscription?.remove();
    };
  }, []);

  const resolvedMode = resolveThemeMode(mode, systemScheme);
  const palette = paletteForTheme(mode, systemScheme);
  const value = useMemo<DshThemeContextValue>(
    () => ({ mode, resolvedMode, palette, reducedMotion }),
    [mode, resolvedMode, palette, reducedMotion],
  );

  return <DshThemeContext.Provider value={value}>{children}</DshThemeContext.Provider>;
}

/**
 * Reads the active theme.
 *
 * @returns The resolved mode, palette and reduced-motion flag.
 * @throws When called outside a {@link DshThemeProvider}; a silent default
 * would paint the wrong theme instead of failing at the composition site.
 */
export function useDshTheme(): DshThemeContextValue {
  const value = useContext(DshThemeContext);
  if (value === null) {
    throw new Error('useDshTheme must be used inside a DshThemeProvider.');
  }
  return value;
}
