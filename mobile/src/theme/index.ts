/**
 * The React Native theme package.
 *
 * `tokens.generated.ts` is the resolved design-token table (regenerate with
 * `node mobile/scripts/sync_theme_tokens.mjs`); `theme.ts` adds the palettes,
 * radii, type, motion and elevation semantics; `ThemeProvider.tsx` resolves
 * the stored appearance and exposes it through `useDshTheme()`.
 */

export * from './tokens.generated';
export * from './theme';
export * from './ThemeProvider';
