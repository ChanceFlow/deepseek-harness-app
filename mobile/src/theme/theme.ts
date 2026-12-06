/**
 * The React Native theme: the pin's design tokens as one cross-platform
 * palette, radius scale, type scale, motion scale and elevation family.
 *
 * The values come from the same sheets the Flutter shell ported
 * (`flutter/app/lib/theme/theme.dart`): the reference's `--dsw-alias-*`,
 * `--dsw-specific-*`, `--dsw-radius-*`, `--dsw-font-*` and
 * `--ds-transition-*` tokens. `tokens.generated.ts` holds the resolved tables
 * so the CSS and this module cannot drift; this file adds the semantics the
 * pin leaves to the product:
 *
 * - the AA text inks for success and warning,
 * - the running row's mixed divider,
 * - the opaque menu fill a surface without a backdrop blur wears,
 * - the OLED appearance, which moves only the surface family.
 *
 * Appearance choices follow the Flutter shell: light and dark are the pin's
 * two alias bindings, `system` follows the device, and `oled` is the dark
 * aliases on a pure-black page. Only the page and the raised layers move on
 * OLED; every ink keeps its dark value so contrast is preserved.
 */

import { Platform } from 'react-native';

import {
  dshAliasesDark,
  dshAliasesLight,
  dshRadius,
  dshTransitions,
  dshTypeSteps,
} from './tokens.generated';

/** The appearance the app stores. `system` follows the device scheme. */
export type ThemeMode = 'system' | 'light' | 'dark' | 'oled';

/** The appearance actually painted after `system` resolves. */
export type ResolvedThemeMode = 'light' | 'dark' | 'oled';

/** One token name in the generated alias table (`bgBase`, `borderL1`, ...). */
export type DshColorToken = keyof typeof dshAliasesLight;

/** The pin's alias table: every `--dsw-alias-*`, `--dsw-specific-*` and menu token. */
export type DshColorTokens = Record<DshColorToken, string>;

/**
 * A complete theme palette: the generated alias table plus the values the
 * product composes from it.
 */
export type DshPalette = DshColorTokens & {
  /** Success ink for text, tuned to clear 4.5:1 on the page (not `stateSuccessPrimary`). */
  successInk: string;
  /** Warning ink for text, tuned to clear 4.5:1 on the page (not `stateWarnPrimary`). */
  warningInk: string;
  /**
   * The running row's hairline:
   * `color-mix(in srgb, var(--dsw-alias-border-l1) 75%, var(--dsw-alias-border-l2))`
   * (`ChatView.module.css` `.runningDivider`).
   */
  runningDivider: string;
  /**
   * `menuSurfaceFill` alpha-composited onto `bgBase`: the fill a menu wears
   * when it cannot blur the page behind it (RN has no backdrop filter).
   */
  menuSurfaceOpaque: string;
  /** Whether this palette is the dark binding (both dark and OLED). */
  isDark: boolean;
  /** Whether this palette is the pure-black OLED appearance. */
  isOled: boolean;
};

interface RgbaColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const HEX_COLOR = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i;
const RGBA_COLOR = /^rgba\(([^)]+)\)$/i;

/**
 * Parses the two colour forms `tokens.generated.ts` emits: `#RRGGBB` and
 * `rgba(r, g, b, a)`.
 *
 * @param value - A generated colour string.
 * @returns The four channels; alpha is 0..1.
 */
function parseColor(value: string): RgbaColor {
  const hex = HEX_COLOR.exec(value);
  if (hex !== null) {
    const rgb = Number.parseInt(hex[1], 16);
    return {
      r: (rgb >> 16) & 0xff,
      g: (rgb >> 8) & 0xff,
      b: rgb & 0xff,
      a: hex[2] === undefined ? 1 : Number.parseInt(hex[2], 16) / 255,
    };
  }
  const rgba = RGBA_COLOR.exec(value);
  if (rgba === null) throw new Error(`Unsupported DSH colour: ${value}`);
  const channels = rgba[1].split(',').map((part) => Number.parseFloat(part.trim()));
  if (channels.length !== 4 || channels.some((channel) => !Number.isFinite(channel))) {
    throw new Error(`Unsupported DSH colour: ${value}`);
  }
  return { r: channels[0], g: channels[1], b: channels[2], a: channels[3] };
}

/**
 * Formats a colour the way the generated tables do: `#RRGGBB` when opaque,
 * `rgba(r, g, b, a)` when translucent.
 *
 * @param color - The channels to format.
 * @returns A CSS colour string RN styles accept.
 */
function formatColor(color: RgbaColor): string {
  const alpha = Math.round(color.a * 10000) / 10000;
  if (alpha >= 1) {
    const channel = (value: number): string =>
      Math.round(value).toString(16).toUpperCase().padStart(2, '0');
    return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
  }
  return `rgba(${Math.round(color.r)}, ${Math.round(color.g)}, ${Math.round(color.b)}, ${alpha})`;
}

/**
 * `color-mix(in srgb, left weight, right)` with premultiplied alpha, the same
 * arithmetic the Flutter theme documents for `Color.lerp`.
 *
 * @param left - First colour (the one `weight` belongs to).
 * @param right - Second colour.
 * @param weight - Share of the first colour, 0..1.
 * @returns The mixed CSS colour string.
 */
function mixColors(left: string, right: string, weight: number): string {
  const first = parseColor(left);
  const second = parseColor(right);
  const share = Math.min(1, Math.max(0, weight));
  const alpha = first.a * share + second.a * (1 - share);
  if (alpha <= 0) return 'rgba(0, 0, 0, 0)';
  return formatColor({
    r: (first.r * first.a * share + second.r * second.a * (1 - share)) / alpha,
    g: (first.g * first.a * share + second.g * second.a * (1 - share)) / alpha,
    b: (first.b * first.a * share + second.b * second.a * (1 - share)) / alpha,
    a: alpha,
  });
}

/**
 * Alpha-composites `foreground` over `background`, the RN form of painting a
 * translucent fill on an opaque page (`Color.alphaBlend` in Flutter).
 *
 * @param foreground - The fill, translucent or opaque.
 * @param background - The surface behind it, normally opaque.
 * @returns The composited CSS colour string.
 */
function compositeColor(foreground: string, background: string): string {
  const over = parseColor(foreground);
  const under = parseColor(background);
  const alpha = over.a + under.a * (1 - over.a);
  if (alpha <= 0) return 'rgba(0, 0, 0, 0)';
  return formatColor({
    r: (over.r * over.a + under.r * under.a * (1 - over.a)) / alpha,
    g: (over.g * over.a + under.g * under.a * (1 - over.a)) / alpha,
    b: (over.b * over.a + under.b * under.a * (1 - over.a)) / alpha,
    a: alpha,
  });
}

interface PaletteOverrides {
  readonly bgBase?: string;
  readonly bgLayer1?: string;
  readonly bgLayer2?: string;
  readonly bgLayer3?: string;
  readonly bgOverlay?: string;
  readonly successInk: string;
  readonly warningInk: string;
  readonly isDark: boolean;
  readonly isOled: boolean;
}

/**
 * Completes one generated alias table with the composed semantics.
 *
 * @param aliases - The generated alias table for this brightness.
 * @param overrides - The ink pair and, on OLED, the moved surface family.
 * @returns A complete palette.
 */
function buildPalette(aliases: DshColorTokens, overrides: PaletteOverrides): DshPalette {
  const surface: DshColorTokens = {
    ...aliases,
    bgBase: overrides.bgBase ?? aliases.bgBase,
    bgLayer1: overrides.bgLayer1 ?? aliases.bgLayer1,
    bgLayer2: overrides.bgLayer2 ?? aliases.bgLayer2,
    bgLayer3: overrides.bgLayer3 ?? aliases.bgLayer3,
    bgOverlay: overrides.bgOverlay ?? aliases.bgOverlay,
  };
  return {
    ...surface,
    successInk: overrides.successInk,
    warningInk: overrides.warningInk,
    runningDivider: mixColors(surface.borderL1, surface.borderL2, 0.75),
    menuSurfaceOpaque: compositeColor(surface.menuSurfaceFill, surface.bgBase),
    isDark: overrides.isDark,
    isOled: overrides.isOled,
  };
}

/**
 * The light palette: the pin's `body` alias binding with the app's AA text
 * inks. Success is the deep green theme.dart measures at 6.44:1 on `bgBase`;
 * warning is its deep amber-brown at 6.46:1.
 */
export const dshLightPalette: DshPalette = buildPalette(dshAliasesLight, {
  successInk: '#1B6D24',
  warningInk: '#8D4F00',
  isDark: false,
  isOled: false,
});

/**
 * The dark palette: the pin's `body[data-ds-dark-theme]` alias binding with
 * the dark AA text inks (`successInk` green 300 at 9.06:1, `warningInk`
 * amber-400 at 9.53:1 on `bgBase`).
 */
export const dshDarkPalette: DshPalette = buildPalette(dshAliasesDark, {
  successInk: '#81C784',
  warningInk: '#F7AD31',
  isDark: true,
  isOled: false,
});

/**
 * The OLED palette: the dark aliases on a pure-black page, with the raised
 * layers on a near-black ladder above it.
 *
 * Only the surface family moves, exactly as `DshTheme.oled` in
 * `flutter/app/lib/theme/theme.dart:1361-1379`: `bgBase` is true black so an
 * OLED panel lights no pixel behind the transcript, `bgLayer1`/`2`/`3` step up
 * through `#0F0F13` / `#15151B` / `#232329`, and `bgOverlay` takes the
 * ladder's top step `#2F2F36`. These are the values behind the documented
 * 1.155:1 page-to-chrome step; every ink keeps its dark value, and measured
 * against `#000000` each clears 4.5:1.
 */
export const dshOledPalette: DshPalette = buildPalette(dshAliasesDark, {
  bgBase: '#000000',
  bgLayer1: '#0F0F13',
  bgLayer2: '#15151B',
  bgLayer3: '#232329',
  bgOverlay: '#2F2F36',
  successInk: '#81C784',
  warningInk: '#F7AD31',
  isDark: true,
  isOled: true,
});

/**
 * Resolves the stored appearance against the device scheme.
 *
 * @param mode - The stored appearance choice.
 * @param systemScheme - `useColorScheme()`: `'light'`, `'dark'`, or null.
 * @returns The appearance to paint; `system` never survives resolution.
 */
export function resolveThemeMode(
  mode: ThemeMode,
  systemScheme: 'light' | 'dark' | null | undefined,
): ResolvedThemeMode {
  if (mode === 'system') return systemScheme === 'dark' ? 'dark' : 'light';
  return mode;
}

/**
 * The palette for one resolution.
 *
 * @param mode - The stored appearance choice.
 * @param systemScheme - The device scheme used when `mode` is `system`.
 * @returns The matching palette.
 */
export function paletteForTheme(
  mode: ThemeMode,
  systemScheme?: 'light' | 'dark' | null,
): DshPalette {
  const resolved = resolveThemeMode(mode, systemScheme);
  if (resolved === 'light') return dshLightPalette;
  if (resolved === 'oled') return dshOledPalette;
  return dshDarkPalette;
}

/**
 * The pin's radius steps (`base.css`), plus the app's stadium step. A pill is
 * not a pin token; 999 exceeds half of any app surface, so it resolves to a
 * stadium at every height.
 */
export const DshRadius = {
  ...dshRadius,
  pill: 999,
} as const;

/**
 * The pin's motion tokens: three durations from `--ds-transition-*`, the
 * drawer and sweep timings the WebView shell needs, and the shared
 * `cubic-bezier(0.4, 0, 0.2, 1)` curve.
 *
 * `easeInOut` is a control-point tuple so an animation site can pass it to
 * `Easing.bezier(...DshMotion.easeInOut)` without importing the generated
 * table.
 */
export const DshMotion = {
  /** `--ds-transition-duration-fast`: the cross-fade a row's colour rides. */
  transitionFast: dshTransitions.durationFastMs,
  /** `--ds-transition-duration`: small component transitions. */
  transitionBase: dshTransitions.durationBaseMs,
  /** `--ds-transition-duration-slow`: sheets, toasts and disclosure rows. */
  transitionSlow: dshTransitions.durationSlowMs,
  /** Full-page or large-surface transitions. The pin carries no 450 step. */
  durationLong: 450,
  /** How far the drawer drops the page and how tall the host drawer is. */
  drawerHeight: 96,
  /** The running row's shimmer sweep bounds: min, per-item step, max. */
  sweepMinMs: 240,
  sweepStepMs: 60,
  sweepMaxMs: 600,
  /** `--ds-ease-in-out`: `cubic-bezier(0.4, 0, 0.2, 1)`. */
  easeInOut: dshTransitions.easeInOut,
} as const;

/** The platform UI family RN resolves by name (Latin + Han on Android). */
export const DshFontFamily = {
  ui: Platform.select({ ios: 'System', android: 'sans-serif', default: 'System' }) ?? 'System',
  mono: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }) ?? 'monospace',
} as const;

/** The weights Material 3 and the pin use, as RN's string union. */
export type DshFontWeight = '100' | '200' | '300' | '400' | '500' | '600' | '700' | '800' | '900';

/** One step of `--dsw-font-*`: absolute size, weight and line height, resolved for RN. */
export interface DshTypeStep {
  readonly fontSize: number;
  readonly fontWeight: DshFontWeight;
  readonly lineHeight: number;
  readonly fontFamily: string;
  readonly fontStyle: 'normal' | 'italic';
}

const FONT_WEIGHTS: Record<number, DshFontWeight> = {
  100: '100',
  200: '200',
  300: '300',
  400: '400',
  500: '500',
  600: '600',
  700: '700',
  800: '800',
  900: '900',
};

interface GeneratedTypeStep {
  readonly fontSize: number;
  readonly fontWeight: number;
  readonly lineHeight: number;
  readonly fontStyle: string;
  readonly font: 'ui' | 'code';
}

/**
 * Converts one generated step to an RN text style: the numeric CSS weight
 * becomes RN's string union and the CSS family role selects the platform
 * family.
 *
 * @param step - One generated `--dsw-font-*` step.
 * @returns The RN type step.
 */
function toTypeStep(step: GeneratedTypeStep): DshTypeStep {
  const fontWeight = FONT_WEIGHTS[step.fontWeight];
  if (fontWeight === undefined) {
    throw new Error(`Unsupported DSH type weight: ${step.fontWeight}`);
  }
  return {
    fontSize: step.fontSize,
    fontWeight,
    lineHeight: step.lineHeight,
    fontFamily: step.font === 'code' ? DshFontFamily.mono : DshFontFamily.ui,
    fontStyle: step.fontStyle === 'italic' ? 'italic' : 'normal',
  };
}

/**
 * The generated `--dsw-font-*` steps, keyed exactly as the generated table.
 *
 * @returns Every generated step converted for RN.
 */
function buildGeneratedTypeSteps(): Record<keyof typeof dshTypeSteps, DshTypeStep> {
  const steps = {} as Record<keyof typeof dshTypeSteps, DshTypeStep>;
  for (const name of Object.keys(dshTypeSteps) as (keyof typeof dshTypeSteps)[]) {
    steps[name] = toTypeStep(dshTypeSteps[name]);
  }
  return steps;
}

/**
 * The reference's type steps (`gradient-shadow-text.css:181-271`) plus the
 * chat compositions `theme.dart` names, so a row can be read against the pin
 * line by line. `m18` is named for its Figma step but measures 16, which is
 * what the pin ships. `chatRowTitle`/`chatRowSummary`/`chatRunningLabel` are
 * the shell's own compositions at the default content size.
 */
export const DshType = {
  ...buildGeneratedTypeSteps(),
  chatRowTitle: {
    fontSize: 13,
    fontWeight: '400',
    lineHeight: 24,
    fontFamily: DshFontFamily.ui,
    fontStyle: 'normal',
  },
  chatRowSummary: toTypeStep(dshTypeSteps.xs13),
  chatRunningLabel: {
    fontSize: 12,
    fontWeight: '400',
    lineHeight: 22,
    fontFamily: DshFontFamily.ui,
    fontStyle: 'normal',
  },
} as const;

/** A surface's elevation as RN style properties: the hairline plus one soft shadow. */
export interface DshElevationStyle {
  readonly borderWidth: number;
  readonly borderColor: string;
  readonly shadowColor: string;
  readonly shadowOffset: { readonly width: number; readonly height: number };
  readonly shadowOpacity: number;
  readonly shadowRadius: number;
  readonly elevation: number;
}

const SHADOW_COLOR = '#000000';
const HAIRLINE_WIDTH = 0.5;

/**
 * Builds the RN form of one pin elevation: a hairline ring plus one soft
 * black shadow. The pin stacks two glow layers (`0 3px 8px` and `0 0 16px`)
 * whose combined weight RN's single iOS shadow cannot express; the primary
 * layer is kept and `elevation` approximates the lift on Android.
 *
 * @param stroke - The ring colour; menus rebind it to `borderL3`.
 * @param height - Shadow Y offset in dp.
 * @param radius - Shadow blur radius in dp.
 * @param opacity - Shadow opacity.
 * @param elevation - Android elevation in dp.
 * @returns The RN style properties.
 */
function buildElevation(
  stroke: string,
  height: number,
  radius: number,
  opacity: number,
  elevation: number,
): DshElevationStyle {
  return {
    borderWidth: HAIRLINE_WIDTH,
    borderColor: stroke,
    shadowColor: SHADOW_COLOR,
    shadowOffset: { width: 0, height },
    shadowOpacity: opacity,
    shadowRadius: radius,
    elevation,
  };
}

/**
 * The pin's elevation family (`gradient-shadow-text.css:12-39`): a half-pixel
 * hairline drawn as a border, plus a very soft black shadow. The stroke
 * carries separation in dark mode, where a black shadow is invisible on the
 * dark page.
 */
export const DshElevation = {
  /** `0 0 0 0.5px`: the pin's hairline width. */
  hairlineWidth: HAIRLINE_WIDTH,

  /** The default stroke colour, bound to `borderL4`. */
  strokeColor: (palette: DshPalette): string => palette.borderL4,

  /** The menu material's stroke colour, bound to `borderL3`. */
  menuStrokeColor: (palette: DshPalette): string => palette.borderL3,

  /** The hairline alone, for a surface that carries no shadow. */
  strokeRing: (stroke: string): Pick<DshElevationStyle, 'borderWidth' | 'borderColor'> => ({
    borderWidth: HAIRLINE_WIDTH,
    borderColor: stroke,
  }),

  /** `--dsw-elevation-panel`: the stroke plus one shallow 3/8 dp shadow. */
  panel: (palette: DshPalette, options?: { readonly stroke?: string }): DshElevationStyle =>
    buildElevation(options?.stroke ?? palette.borderL4, 3, 8, 0.03, 2),

  /** `--dsw-elevation-prominent`: the same lift, one step stronger. */
  prominent: (palette: DshPalette, options?: { readonly stroke?: string }): DshElevationStyle =>
    buildElevation(options?.stroke ?? palette.borderL4, 3, 8, 0.04, 3),

  /** `--dsw-elevation-soft`: the input field's wider, fainter lift. */
  soft: (palette: DshPalette, options?: { readonly stroke?: string }): DshElevationStyle =>
    buildElevation(options?.stroke ?? palette.borderL4, 4, 16, 0.03, 1),
} as const;
