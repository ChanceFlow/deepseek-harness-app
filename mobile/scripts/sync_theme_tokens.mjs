#!/usr/bin/env node
/**
 * sync_theme_tokens.mjs - regenerate the React Native theme tokens from the
 * pinned dsh Web client's design-token sheets.
 *
 * The token source of truth is the reference submodule:
 *   reference/deepseek-harness/packages/client/ui-theme/src/styles/
 *     base.css, design-platform.css, gradient-shadow-text.css
 *
 * The script follows the same cascade the browser does for the two theme
 * bindings the RN app ships:
 *   - `body`            -> light aliases
 *   - `body[data-ds-dark-theme]` -> dark aliases
 *
 * Every value is resolved to a concrete CSS colour string: `var(...)` chains
 * are followed (including `var(--x, fallback)` and alias-to-alias references)
 * and `color-mix(in srgb, A p%, B)` is evaluated with premultiplied sRGB
 * arithmetic. That is the same arithmetic the Flutter theme documents for
 * `Color.lerp` / `Color.alphaBlend` in flutter/app/lib/theme/theme.dart.
 *
 * Usage:
 *   node mobile/scripts/sync_theme_tokens.mjs          # write tokens.generated.ts
 *   node mobile/scripts/sync_theme_tokens.mjs --check  # exit 1 when stale, 0 when current
 *   node mobile/scripts/sync_theme_tokens.mjs --stdout # print the generated module
 *
 * `--check` is the CI gate: it exits non-zero when `tokens.generated.ts` is
 * missing or differs from the CSS source, so token drift fails a build instead
 * of surfacing as a silently wrong colour.
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..', '..');

const STYLE_DIR = 'reference/deepseek-harness/packages/client/ui-theme/src/styles';
const SOURCE_FILES = [
  `${STYLE_DIR}/base.css`,
  `${STYLE_DIR}/design-platform.css`,
  `${STYLE_DIR}/gradient-shadow-text.css`,
];
const OUTPUT_FILE = 'mobile/src/theme/tokens.generated.ts';

const LIGHT_SELECTOR = 'body';
const DARK_SELECTOR = 'body[data-ds-dark-theme]';
const ROOT_SELECTOR = ':root';

// ---------------------------------------------------------------------------
// CSS parsing
// ---------------------------------------------------------------------------

/**
 * Splits a CSS value on top-level commas, leaving commas inside parentheses or
 * quotes untouched. `color-mix`, `var` fallbacks, `rgb`, and font stacks all
 * rely on this.
 *
 * @param {string} value
 * @returns {string[]}
 */
function splitTopLevel(value) {
  /** @type {string[]} */
  const parts = [];
  let current = '';
  let depth = 0;
  let quote = null;
  for (const char of value) {
    if (quote !== null) {
      current += char;
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim() !== '') parts.push(current.trim());
  return parts;
}

/**
 * @typedef {{ selectors: string[], declarations: { name: string, value: string }[] }} CssRule
 */

/**
 * Parses a stylesheet into rules. The token sheets are flat (no at-rules,
 * no nested blocks), so a single block scan is enough.
 *
 * @param {string} css
 * @returns {CssRule[]}
 */
function parseCss(css) {
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  /** @type {CssRule[]} */
  const rules = [];
  const rulePattern = /([^{}]+)\{([^{}]*)\}/g;
  let match;
  while ((match = rulePattern.exec(withoutComments)) !== null) {
    const selectors = match[1]
      .split(',')
      .map((selector) => selector.trim().replace(/\s+/g, ' '))
      .filter((selector) => selector !== '');
    /** @type {{ name: string, value: string }[]} */
    const declarations = [];
    for (const chunk of match[2].split(';')) {
      const colon = chunk.indexOf(':');
      if (colon < 0) continue;
      const name = chunk.slice(0, colon).trim();
      if (!name.startsWith('--')) continue;
      const value = chunk.slice(colon + 1).trim().replace(/\s+/g, ' ');
      declarations.push({ name, value });
    }
    rules.push({ selectors, declarations });
  }
  return rules;
}

/**
 * Merges every declaration that applies to one selector, in source order, so
 * a later declaration overrides an earlier one exactly as the cascade does.
 *
 * @param {CssRule[]} rules
 * @param {string} selector
 * @returns {Map<string, string>}
 */
function declarationsFor(rules, selector) {
  /** @type {Map<string, string>} */
  const merged = new Map();
  for (const rule of rules) {
    if (!rule.selectors.includes(selector)) continue;
    for (const declaration of rule.declarations) {
      merged.set(declaration.name, declaration.value);
    }
  }
  return merged;
}

/**
 * Builds an effective declaration map for one theme by layering the sheets the
 * way the cascade does: `:root` first, then every `body` rule, then the dark
 * overrides for the dark theme.
 *
 * @param {CssRule[]} rules
 * @param {boolean} dark
 * @returns {Map<string, string>}
 */
function buildThemeDeclarations(rules, dark) {
  const layers = [declarationsFor(rules, ROOT_SELECTOR), declarationsFor(rules, LIGHT_SELECTOR)];
  if (dark) layers.push(declarationsFor(rules, DARK_SELECTOR));
  /** @type {Map<string, string>} */
  const merged = new Map();
  for (const layer of layers) {
    for (const [name, value] of layer) merged.set(name, value);
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Colour resolution
// ---------------------------------------------------------------------------

const NAMED_COLORS = new Map([
  ['transparent', { r: 0, g: 0, b: 0, a: 0 }],
  ['black', { r: 0, g: 0, b: 0, a: 1 }],
  ['white', { r: 255, g: 255, b: 255, a: 1 }],
]);

/**
 * @typedef {{ r: number, g: number, b: number, a: number }} Rgba
 */

/**
 * Finds the matching closing parenthesis for an opening one.
 *
 * @param {string} value
 * @param {number} openIndex
 * @returns {number}
 */
function matchingParen(value, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < value.length; index += 1) {
    if (value[index] === '(') depth += 1;
    if (value[index] === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  throw new Error(`Unbalanced parentheses in CSS value: ${value}`);
}

/**
 * Resolves one declaration to an Rgba colour, following `var(...)` chains and
 * evaluating `color-mix(in srgb, ...)`.
 *
 * @param {string} name
 * @param {Map<string, string>} declarations
 * @param {string[]} [stack]
 * @returns {Rgba}
 */
function resolveColor(name, declarations, stack = []) {
  if (stack.includes(name)) {
    throw new Error(`Circular var(...) reference: ${[...stack, name].join(' -> ')}`);
  }
  const raw = declarations.get(name);
  if (raw === undefined) throw new Error(`Missing CSS declaration for ${name}`);
  return resolveColorValue(raw, declarations, [...stack, name]);
}

/**
 * @param {string} value
 * @param {Map<string, string>} declarations
 * @param {string[]} stack
 * @returns {Rgba}
 */
function resolveColorValue(value, declarations, stack) {
  const trimmed = value.trim();
  if (trimmed === '') throw new Error('Empty colour value');

  if (trimmed.startsWith('var(')) {
    const close = matchingParen(trimmed, 3);
    const args = splitTopLevel(trimmed.slice(4, close));
    const reference = args[0];
    if (reference === undefined || reference === '') {
      throw new Error(`Malformed var(): ${trimmed}`);
    }
    const declared = declarations.get(reference);
    if (declared !== undefined) {
      if (stack.includes(reference)) {
        throw new Error(`Circular var(...) reference: ${[...stack, reference].join(' -> ')}`);
      }
      return resolveColorValue(declared, declarations, [...stack, reference]);
    }
    if (args[1] !== undefined) return resolveColorValue(args[1], declarations, stack);
    throw new Error(`Unresolved var(${reference}) inside ${stack.join(' -> ')}`);
  }

  if (trimmed.startsWith('color-mix(')) {
    return resolveColorMix(trimmed, declarations, stack);
  }

  const named = NAMED_COLORS.get(trimmed.toLowerCase());
  if (named !== undefined) return { ...named };

  if (trimmed.startsWith('#')) {
    return parseHexColor(trimmed);
  }

  const rgbMatch = /^rgba?\(([\s\S]*)\)$/i.exec(trimmed);
  if (rgbMatch !== null) {
    return parseRgbFunction(rgbMatch[1]);
  }

  throw new Error(`Unsupported colour value: ${trimmed}`);
}

/**
 * @param {string} value
 * @returns {Rgba}
 */
function parseHexColor(value) {
  const hex = value.slice(1);
  const expand = (short) =>
    short
      .split('')
      .map((digit) => digit + digit)
      .join('');
  let body = hex;
  if (body.length === 3 || body.length === 4) body = expand(body);
  if (body.length !== 6 && body.length !== 8) {
    throw new Error(`Unsupported hex colour: ${value}`);
  }
  if (!/^[0-9a-f]+$/i.test(body)) throw new Error(`Unsupported hex colour: ${value}`);
  const channel = (offset) => Number.parseInt(body.slice(offset, offset + 2), 16);
  return {
    r: channel(0),
    g: channel(2),
    b: channel(4),
    a: body.length === 8 ? channel(6) / 255 : 1,
  };
}

/**
 * Parses the inside of `rgb(...)` / `rgba(...)` in either the comma form the
 * pin writes for alpha colours or the space/slash form it uses for gradients.
 *
 * @param {string} body
 * @returns {Rgba}
 */
function parseRgbFunction(body) {
  const slashParts = body.split('/');
  const channelsPart = slashParts[0];
  const alphaPart = slashParts[1];
  const commaParts = channelsPart.includes(',')
    ? channelsPart.split(',').map((part) => part.trim())
    : null;
  let channels;
  let channelAlpha;
  if (commaParts !== null) {
    if (commaParts.length === 4) {
      channels = commaParts.slice(0, 3);
      channelAlpha = commaParts[3];
    } else if (commaParts.length === 3) {
      channels = commaParts;
    } else {
      throw new Error(`Unsupported rgb() value: rgb(${body})`);
    }
  } else {
    channels = channelsPart.trim().split(/\s+/).filter((part) => part !== '');
    if (channels.length !== 3) throw new Error(`Unsupported rgb() value: rgb(${body})`);
  }

  const parseChannel = (part) => {
    const trimmed = part.trim();
    if (trimmed.endsWith('%')) {
      return Math.round((Number.parseFloat(trimmed) / 100) * 255);
    }
    return Math.round(Number.parseFloat(trimmed));
  };

  const parseAlpha = (part) => {
    if (part === undefined) return 1;
    const trimmed = part.trim();
    if (trimmed === '') return 1;
    if (trimmed.endsWith('%')) return Number.parseFloat(trimmed) / 100;
    return Number.parseFloat(trimmed);
  };

  const alphaSource = alphaPart !== undefined ? alphaPart : channelAlpha;
  const alpha = parseAlpha(alphaSource);
  if (!Number.isFinite(alpha)) throw new Error(`Unsupported alpha in rgb(${body})`);
  return {
    r: parseChannel(channels[0]),
    g: parseChannel(channels[1]),
    b: parseChannel(channels[2]),
    a: alpha,
  };
}

/**
 * Evaluates `color-mix(in srgb, A [p%], B [q%])`. Weights default the missing
 * percentage to the remainder, and normalization lets `p + q` be any pair of
 * positive numbers. Mixing uses premultiplied alpha, so mixing an opaque colour
 * into `transparent` keeps the colour and takes the weight as its alpha.
 *
 * @param {string} value
 * @param {Map<string, string>} declarations
 * @param {string[]} stack
 * @returns {Rgba}
 */
function resolveColorMix(value, declarations, stack) {
  const close = matchingParen(value, value.indexOf('('));
  const args = splitTopLevel(value.slice(value.indexOf('(') + 1, close));
  if (args.length !== 3) throw new Error(`Unsupported color-mix(): ${value}`);
  const interpolation = args[0].replace(/\s+/g, ' ').trim();
  if (interpolation !== 'in srgb') {
    throw new Error(`Unsupported color-mix() interpolation space: ${interpolation}`);
  }

  /** @param {string} stop */
  const parseStop = (stop) => {
    const percentageMatch = /\s([\d.]+)%$/.exec(stop);
    const percentage = percentageMatch === null ? null : Number.parseFloat(percentageMatch[1]);
    const colorSource = percentageMatch === null ? stop : stop.slice(0, percentageMatch.index).trim();
    return { percentage, color: resolveColorValue(colorSource, declarations, stack) };
  };

  const first = parseStop(args[1]);
  const second = parseStop(args[2]);
  const firstWeight = first.percentage ?? (second.percentage === null ? 50 : 100 - second.percentage);
  const secondWeight = second.percentage ?? (first.percentage === null ? 50 : 100 - first.percentage);
  const total = firstWeight + secondWeight;
  if (!(total > 0) || !Number.isFinite(total)) {
    throw new Error(`Invalid color-mix() weights: ${value}`);
  }
  const w1 = firstWeight / total;
  const w2 = secondWeight / total;
  const alpha = first.color.a * w1 + second.color.a * w2;
  if (alpha <= 0) return { r: 0, g: 0, b: 0, a: 0 };
  return {
    r: (first.color.r * first.color.a * w1 + second.color.r * second.color.a * w2) / alpha,
    g: (first.color.g * first.color.a * w1 + second.color.g * second.color.a * w2) / alpha,
    b: (first.color.b * first.color.a * w1 + second.color.b * second.color.a * w2) / alpha,
    a: alpha,
  };
}

/**
 * Formats a resolved colour as the RN theme consumes it: `#RRGGBB` when
 * opaque, `rgba(r, g, b, a)` when translucent.
 *
 * @param {Rgba} color
 * @returns {string}
 */
function formatColor(color) {
  const alpha = Math.round(color.a * 10000) / 10000;
  if (alpha >= 1) {
    const channel = (value) => Math.round(value).toString(16).toUpperCase().padStart(2, '0');
    return `#${channel(color.r)}${channel(color.g)}${channel(color.b)}`;
  }
  const channel = (value) => Math.round(value);
  return `rgba(${channel(color.r)}, ${channel(color.g)}, ${channel(color.b)}, ${alpha})`;
}

// ---------------------------------------------------------------------------
// Length and typography resolution
// ---------------------------------------------------------------------------

/**
 * Substitutes every `var(...)` in an expression with its declared value or
 * fallback, recursively.
 *
 * @param {string} value
 * @param {Map<string, string>} declarations
 * @param {string[]} [stack]
 * @returns {string}
 */
function resolveVars(value, declarations, stack = []) {
  let expression = value.trim();
  let guard = 0;
  while (expression.includes('var(')) {
    const start = expression.indexOf('var(');
    const close = matchingParen(expression, start + 3);
    const args = splitTopLevel(expression.slice(start + 4, close));
    const reference = args[0];
    if (reference === undefined || reference === '') {
      throw new Error(`Malformed var() in ${value}`);
    }
    let replacement;
    const declared = declarations.get(reference);
    if (declared !== undefined) {
      if (stack.includes(reference)) {
        throw new Error(`Circular var(...) reference: ${[...stack, reference].join(' -> ')}`);
      }
      replacement = resolveVars(declared, declarations, [...stack, reference]);
    } else if (args[1] !== undefined) {
      replacement = resolveVars(args[1], declarations, stack);
    } else {
      throw new Error(`Unresolved var(${reference}) in ${value}`);
    }
    expression =
      expression.slice(0, start) + `(${replacement})` + expression.slice(close + 1);
    guard += 1;
    if (guard > 100) throw new Error(`Too many var() substitutions in ${value}`);
  }
  return expression;
}

/**
 * Tokenizes a CSS length expression. Only pixel lengths occur in the type
 * sheet, so every number resolves to px.
 *
 * @param {string} expression
 * @returns {{ type: 'number', value: number } | { type: 'ident', value: string } | { type: 'punct', value: string }[]}
 */
function tokenizeLength(expression) {
  /** @type {({ type: 'number', value: number } | { type: 'ident', value: string } | { type: 'punct', value: string })[]} */
  const tokens = [];
  let index = 0;
  while (index < expression.length) {
    const char = expression[index];
    if (/\s/.test(char)) {
      index += 1;
      continue;
    }
    const numberMatch = /^-?(?:\d+(?:\.\d+)?|\.\d+)(px)?/.exec(expression.slice(index));
    if (numberMatch !== null) {
      tokens.push({ type: 'number', value: Number.parseFloat(numberMatch[0]) });
      index += numberMatch[0].length;
      continue;
    }
    if (/[a-zA-Z]/.test(char)) {
      const identMatch = /^[a-zA-Z][a-zA-Z_-]*/.exec(expression.slice(index));
      if (identMatch === null) throw new Error(`Malformed identifier in ${expression}`);
      tokens.push({ type: 'ident', value: identMatch[0] });
      index += identMatch[0].length;
      continue;
    }
    if ('()+-*/,'.includes(char)) {
      tokens.push({ type: 'punct', value: char });
      index += 1;
      continue;
    }
    throw new Error(`Unsupported token '${char}' in length expression: ${expression}`);
  }
  return tokens;
}

/**
 * Evaluates a tokenized CSS length expression (`calc`, `min`, `max`, + - * /).
 *
 * @param {ReturnType<typeof tokenizeLength>} tokens
 * @returns {number}
 */
function evaluateLengthTokens(tokens) {
  let index = 0;
  const peek = () => tokens[index];
  const expect = (value) => {
    const token = peek();
    if (token === undefined || token.type !== 'punct' || token.value !== value) {
      throw new Error(`Expected '${value}' in length expression`);
    }
    index += 1;
  };

  /** @returns {number} */
  const parseExpression = () => {
    let value = parseTerm();
    for (;;) {
      const token = peek();
      if (token === undefined || token.type !== 'punct' || (token.value !== '+' && token.value !== '-')) {
        return value;
      }
      index += 1;
      const right = parseTerm();
      value = token.value === '+' ? value + right : value - right;
    }
  };

  /** @returns {number} */
  const parseTerm = () => {
    let value = parseFactor();
    for (;;) {
      const token = peek();
      if (token === undefined || token.type !== 'punct' || (token.value !== '*' && token.value !== '/')) {
        return value;
      }
      index += 1;
      const right = parseFactor();
      value = token.value === '*' ? value * right : value / right;
    }
  };

  /** @returns {number} */
  const parseFactor = () => {
    const token = peek();
    if (token === undefined) throw new Error('Unexpected end of length expression');
    if (token.type === 'punct' && (token.value === '+' || token.value === '-')) {
      index += 1;
      const value = parseFactor();
      return token.value === '-' ? -value : value;
    }
    return parsePrimary();
  };

  /** @returns {number} */
  const parsePrimary = () => {
    const token = peek();
    if (token === undefined) throw new Error('Unexpected end of length expression');
    if (token.type === 'number') {
      index += 1;
      return token.value;
    }
    if (token.type === 'punct' && token.value === '(') {
      index += 1;
      const value = parseExpression();
      expect(')');
      return value;
    }
    if (token.type === 'ident') {
      const name = token.value;
      index += 1;
      expect('(');
      /** @type {number[]} */
      const args = [];
      if (peek() !== undefined && !(peek().type === 'punct' && peek().value === ')')) {
        args.push(parseExpression());
        while (peek() !== undefined && peek().type === 'punct' && peek().value === ',') {
          index += 1;
          args.push(parseExpression());
        }
      }
      expect(')');
      if (name === 'calc') {
        if (args.length !== 1) throw new Error('calc() takes one argument');
        return args[0];
      }
      if (name === 'min') return Math.min(...args);
      if (name === 'max') return Math.max(...args);
      throw new Error(`Unsupported length function: ${name}`);
    }
    throw new Error(`Unexpected token in length expression: ${JSON.stringify(token)}`);
  };

  const result = parseExpression();
  if (index !== tokens.length) throw new Error('Unexpected trailing tokens in length expression');
  return result;
}

/**
 * Resolves and evaluates one CSS length to a number of pixels.
 *
 * @param {string} value
 * @param {Map<string, string>} declarations
 * @returns {number}
 */
function resolveLength(value, declarations) {
  const substituted = resolveVars(value, declarations);
  let result;
  try {
    result = evaluateLengthTokens(tokenizeLength(substituted));
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot evaluate length '${value}' (resolved to '${substituted}'): ${reason}`);
  }
  if (!Number.isFinite(result)) throw new Error(`Non-finite length: ${value}`);
  return result;
}

// ---------------------------------------------------------------------------
// Token extraction
// ---------------------------------------------------------------------------

/**
 * Converts a kebab-case token suffix to camelCase (`bg-layer-2` -> `bgLayer2`).
 *
 * @param {string} kebab
 * @returns {string}
 */
function camelCase(kebab) {
  return kebab
    .split('-')
    .filter((part) => part !== '')
    .map((part, index) =>
      index === 0 ? part : part.charAt(0).toUpperCase() + part.slice(1),
    )
    .join('');
}

/**
 * @param {string} name
 * @returns {string}
 */
function staticTokenKey(name) {
  if (!name.startsWith('--dsw-static-')) throw new Error(`Not a static token: ${name}`);
  return camelCase(name.slice('--dsw-static-'.length));
}

/**
 * @param {string} name
 * @returns {string}
 */
function aliasTokenKey(name) {
  if (name.startsWith('--dsw-alias-')) return camelCase(name.slice('--dsw-alias-'.length));
  if (name.startsWith('--dsw-specific-')) {
    const suffix = camelCase(name.slice('--dsw-specific-'.length));
    return `specific${suffix.charAt(0).toUpperCase()}${suffix.slice(1)}`;
  }
  if (name === '--dsw-menu-surface-fill') return 'menuSurfaceFill';
  throw new Error(`Not an alias token: ${name}`);
}

/**
 * @param {string} name
 * @returns {boolean}
 */
function isAliasToken(name) {
  return (
    name.startsWith('--dsw-alias-') ||
    name.startsWith('--dsw-specific-') ||
    name === '--dsw-menu-surface-fill'
  );
}

/**
 * @param {Map<string, string>} declarations
 * @returns {{ key: string, value: unknown }[]}
 */
function collectStaticPalette(declarations) {
  return [...declarations.keys()]
    .filter((name) => name.startsWith('--dsw-static-'))
    .sort()
    .map((name) => ({
      key: staticTokenKey(name),
      value: formatColor(resolveColor(name, declarations)),
    }));
}

/**
 * @param {Map<string, string>} declarations
 * @returns {{ key: string, value: unknown }[]}
 */
function collectAliases(declarations) {
  return [...declarations.keys()]
    .filter(isAliasToken)
    .sort()
    .map((name) => ({
      key: aliasTokenKey(name),
      value: formatColor(resolveColor(name, declarations)),
    }));
}

/**
 * Parses a font stack, flattening `var(...)` references to the built-in stacks
 * and dropping the repeated families `base.css` keeps as fallbacks.
 *
 * @param {string} value
 * @param {Map<string, string>} declarations
 * @returns {string[]}
 */
function parseFontStack(value, declarations) {
  /** @type {string[]} */
  const families = [];
  for (const part of splitTopLevel(value)) {
    const trimmed = part.trim();
    if (trimmed.startsWith('var(')) {
      const close = matchingParen(trimmed, 3);
      const args = splitTopLevel(trimmed.slice(4, close));
      const reference = args[0];
      const declared = declarations.get(reference);
      if (declared !== undefined) {
        families.push(...parseFontStack(declared, declarations));
      } else if (args[1] !== undefined) {
        families.push(...parseFontStack(args[1], declarations));
      }
      continue;
    }
    const family = trimmed.replace(/^['"]/, '').replace(/['"]$/, '').trim();
    if (family !== '' && !families.includes(family)) families.push(family);
  }
  return families;
}

/**
 * Collects the `--dsw-font-*` type steps. A step is the longhand quartet
 * `-font-size`, `-font-weight`, `-line-height`, `-font-style` plus the family
 * the sheet names; the RN layer maps `font: 'ui' | 'code'` through
 * `Platform.select`.
 *
 * @param {Map<string, string>} declarations
 * @returns {{ key: string, value: unknown }[]}
 */
function collectTypeSteps(declarations) {
  const stepNames = [...declarations.keys()]
    .map((name) => /^--dsw-font-(.+)-font-size$/.exec(name))
    .filter((match) => match !== null)
    .map((match) => match[1])
    .sort();

  return stepNames.map((step) => {
    const prefix = `--dsw-font-${step}`;
    const size = resolveLength(declarations.get(`${prefix}-font-size`), declarations);
    const weightRaw = declarations.get(`${prefix}-font-weight`);
    const lineHeightRaw = declarations.get(`${prefix}-line-height`);
    const styleRaw = declarations.get(`${prefix}-font-style`);
    if (weightRaw === undefined || lineHeightRaw === undefined) {
      throw new Error(`Incomplete font step ${prefix}: missing weight or line-height`);
    }
    const familyRaw = declarations.get(`${prefix}-font-family`) ?? 'var(--dsw-font-family)';
    const font = /(?:^|[^a-z-])--ds-font-family-code|--dsh-font-family-code/.test(familyRaw)
      ? 'code'
      : 'ui';
    return {
      key: camelCase(step),
      value: {
        fontSize: size,
        fontWeight: Number.parseInt(weightRaw, 10),
        lineHeight: resolveLength(lineHeightRaw, declarations),
        fontStyle: (styleRaw ?? 'normal').trim(),
        font,
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Generated module emission
// ---------------------------------------------------------------------------

/**
 * @param {unknown} value
 * @returns {string}
 */
function formatLiteral(value) {
  if (typeof value === 'string') return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return `[${value.map(formatLiteral).join(', ')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value);
    return `{ ${entries.map(([key, entry]) => `${key}: ${formatLiteral(entry)}`).join(', ')} }`;
  }
  throw new Error(`Cannot emit literal: ${String(value)}`);
}

/**
 * @param {{ key: string, value: unknown }[]} entries
 * @returns {string}
 */
function objectLiteral(entries) {
  return ['{', ...entries.map(({ key, value }) => `  ${key}: ${formatLiteral(value)},`), '}'].join('\n');
}

/**
 * @param {{ key: string, value: unknown }[]} entries
 * @returns {string}
 */
function stringArrayLiteral(entries) {
  return `[${entries.map((entry) => formatLiteral(entry)).join(', ')}]`;
}

/**
 * Builds the full generated module from the parsed sheets.
 *
 * @param {string} baseCss
 * @param {string} platformCss
 * @param {string} gradientCss
 * @returns {string}
 */
function generateModule(baseCss, platformCss, gradientCss) {
  const rules = [
    ...parseCss(baseCss),
    ...parseCss(platformCss),
    ...parseCss(gradientCss),
  ];

  const lightDeclarations = buildThemeDeclarations(rules, false);
  const darkDeclarations = buildThemeDeclarations(rules, true);
  const rootDeclarations = declarationsFor(rules, ROOT_SELECTOR);

  const lightStatic = collectStaticPalette(lightDeclarations);
  const darkStatic = collectStaticPalette(darkDeclarations);
  assertSameKeys('static palette', lightStatic, darkStatic);

  const lightAliases = collectAliases(lightDeclarations);
  const darkAliases = collectAliases(darkDeclarations);
  assertSameKeys('alias table', lightAliases, darkAliases);

  const requiredAliases = ['bgBase', 'bgLayer1', 'bgLayer2', 'bgLayer3', 'borderL1', 'menuSurfaceFill'];
  const lightAliasKeys = new Set(lightAliases.map((entry) => entry.key));
  for (const required of requiredAliases) {
    if (!lightAliasKeys.has(required)) {
      throw new Error(`Required alias '${required}' is missing from the token sheets`);
    }
  }

  // Radii: the pin's named scale; `pill` is the app's stadium step and lives in
  // theme.ts because the pin carries no token for it.
  const radii = ['xs', 'sm', 'md', 'lg', 'xl', 'panel'].map((step) => {
    const name = `--dsw-radius-${step}`;
    const value = rootDeclarations.get(name);
    if (value === undefined) throw new Error(`Missing radius token ${name}`);
    return { key: step, value: resolveLength(value, rootDeclarations) };
  });

  // Motion: three durations in seconds plus the shared easing curve.
  const duration = (name) => {
    const raw = rootDeclarations.get(name);
    if (raw === undefined) throw new Error(`Missing transition token ${name}`);
    const match = /^([\d.]+)(ms|s)$/.exec(raw.trim());
    if (match === null) throw new Error(`Unsupported duration value for ${name}: ${raw}`);
    const amount = Number.parseFloat(match[1]);
    return Math.round(match[2] === 's' ? amount * 1000 : amount);
  };
  const easeRaw = rootDeclarations.get('--ds-ease-in-out');
  if (easeRaw === undefined) throw new Error('Missing --ds-ease-in-out');
  const easeMatch = /^cubic-bezier\(([\s\S]*)\)$/.exec(easeRaw.trim());
  if (easeMatch === null) throw new Error(`Unsupported easing token: ${easeRaw}`);
  const easing = easeMatch[1].split(',').map((part) => Number.parseFloat(part.trim()));
  if (easing.length !== 4 || easing.some((value) => !Number.isFinite(value))) {
    throw new Error(`Unsupported easing token: ${easeRaw}`);
  }
  const transitions = {
    durationFastMs: duration('--ds-transition-duration-fast'),
    durationBaseMs: duration('--ds-transition-duration'),
    durationSlowMs: duration('--ds-transition-duration-slow'),
    easeInOut: easing,
  };

  // Font stacks resolve the built-in families; the RN layer turns `font` into
  // a `Platform.select` family per step.
  const uiStackRaw = rootDeclarations.get('--dsh-font-family-text-default');
  const codeStackRaw = rootDeclarations.get('--dsh-font-family-code-default');
  const brandStackRaw = rootDeclarations.get('--dsw-font-family-brand');
  if (uiStackRaw === undefined || codeStackRaw === undefined || brandStackRaw === undefined) {
    throw new Error('Missing built-in font family tokens in base.css');
  }
  const fontStacks = {
    ui: parseFontStack(uiStackRaw, rootDeclarations),
    brand: parseFontStack(brandStackRaw, rootDeclarations),
    code: parseFontStack(codeStackRaw, rootDeclarations),
  };
  if (fontStacks.ui.length === 0 || fontStacks.code.length === 0) {
    throw new Error('Built-in font stacks resolved empty');
  }

  const typeSteps = collectTypeSteps(lightDeclarations);
  if (typeSteps.length === 0) throw new Error('No --dsw-font-* steps parsed from the token sheets');

  const lines = [];
  lines.push('/**');
  lines.push(' * AUTO-GENERATED FILE - do not edit by hand.');
  lines.push(' *');
  lines.push(' * Source sheets (pinned reference submodule):');
  for (const source of SOURCE_FILES) lines.push(` *   ${source}`);
  lines.push(' *');
  lines.push(' * Regenerate: node mobile/scripts/sync_theme_tokens.mjs');
  lines.push(' * Gate drift:  node mobile/scripts/sync_theme_tokens.mjs --check');
  lines.push(' *');
  lines.push(' * Colours are CSS-resolved: an opaque value is #RRGGBB and a translucent one');
  lines.push(' * is rgba(r, g, b, a). The script follows var(...) chains and evaluates');
  lines.push(' * color-mix(in srgb, ...) with premultiplied sRGB arithmetic, the same');
  lines.push(' * arithmetic the Flutter theme documents for Color.lerp / Color.alphaBlend');
  lines.push(' * in flutter/app/lib/theme/theme.dart.');
  lines.push(' */');
  lines.push('');
  lines.push('/** The pin\'s `--dsw-static-*` palette on `body` (light theme). */');
  lines.push(`export const dshStaticPalette = ${objectLiteral(lightStatic)} as const;`);
  lines.push('');
  lines.push('/** The pin\'s `--dsw-static-*` palette on `body[data-ds-dark-theme]`. */');
  lines.push(`export const dshStaticPaletteDark = ${objectLiteral(darkStatic)} as const;`);
  lines.push('');
  lines.push('/** The light alias table (`body`): `--dsw-alias-*`, `--dsw-specific-*`, menus. */');
  lines.push(`export const dshAliasesLight = ${objectLiteral(lightAliases)} as const;`);
  lines.push('');
  lines.push('/** The dark alias table (`body[data-ds-dark-theme]`). Key set identical to light. */');
  lines.push(`export const dshAliasesDark = ${objectLiteral(darkAliases)} as const;`);
  lines.push('');
  lines.push('/** The pin\'s `--dsw-radius-*` scale (`base.css`). */');
  lines.push(`export const dshRadius = ${objectLiteral(radii)} as const;`);
  lines.push('');
  lines.push('/** The pin\'s `--ds-transition-*` durations (ms) and `--ds-ease-in-out` curve. */');
  lines.push(`export const dshTransitions = ${objectLiteral([
    { key: 'durationFastMs', value: transitions.durationFastMs },
    { key: 'durationBaseMs', value: transitions.durationBaseMs },
    { key: 'durationSlowMs', value: transitions.durationSlowMs },
    { key: 'easeInOut', value: transitions.easeInOut },
  ])} as const;`);
  lines.push('');
  lines.push('/** Built-in font stacks from `base.css`; the RN layer selects a platform family. */');
  lines.push('export const dshFontStacks = {');
  lines.push(`  ui: ${stringArrayLiteral(fontStacks.ui)},`);
  lines.push(`  brand: ${stringArrayLiteral(fontStacks.brand)},`);
  lines.push(`  code: ${stringArrayLiteral(fontStacks.code)},`);
  lines.push('} as const;');
  lines.push('');
  lines.push('/** The pin\'s `--dsw-font-*` steps: absolute size, weight and line height. */');
  lines.push(`export const dshTypeSteps = ${objectLiteral(typeSteps)} as const;`);

  return `${lines.join('\n')}\n`;
}

/**
 * Fails loud when a light/dark pair disagrees, the one condition the RN theme
 * cannot paper over: a palette missing a token would fall back silently.
 *
 * @param {string} label
 * @param {{ key: string }[]} left
 * @param {{ key: string }[]} right
 */
function assertSameKeys(label, left, right) {
  const leftKeys = new Set(left.map((entry) => entry.key));
  const rightKeys = new Set(right.map((entry) => entry.key));
  const missingRight = [...leftKeys].filter((key) => !rightKeys.has(key));
  const missingLeft = [...rightKeys].filter((key) => !leftKeys.has(key));
  if (missingRight.length === 0 && missingLeft.length === 0) {
    assertNoDuplicates(label, left);
    assertNoDuplicates(label, right);
    return;
  }
  const detail = [
    missingRight.length > 0 ? `light-only: ${missingRight.join(', ')}` : '',
    missingLeft.length > 0 ? `dark-only: ${missingLeft.join(', ')}` : '',
  ]
    .filter((part) => part !== '')
    .join('; ');
  throw new Error(`${label} is asymmetric between themes (${detail})`);
}

/**
 * @param {string} label
 * @param {{ key: string }[]} entries
 */
function assertNoDuplicates(label, entries) {
  const seen = new Set();
  for (const entry of entries) {
    if (seen.has(entry.key)) throw new Error(`${label} has duplicate key '${entry.key}'`);
    seen.add(entry.key);
  }
}

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

/**
 * @param {string} current
 * @param {string} generated
 * @returns {string}
 */
function firstDifference(current, generated) {
  const currentLines = current.split('\n');
  const generatedLines = generated.split('\n');
  const limit = Math.max(currentLines.length, generatedLines.length);
  for (let index = 0; index < limit; index += 1) {
    if (currentLines[index] === generatedLines[index]) continue;
    return [
      `line ${index + 1}:`,
      `  expected: ${generatedLines[index] ?? '<end of file>'}`,
      `  found:    ${currentLines[index] ?? '<end of file>'}`,
    ].join('\n');
  }
  return 'the generated module differs only in trailing content';
}

/**
 * @param {string} relativePath
 * @returns {Promise<string>}
 */
async function readSource(relativePath) {
  const absolutePath = join(REPO_ROOT, relativePath);
  try {
    return await readFile(absolutePath, 'utf8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new Error(`Token source is missing: ${relativePath}`);
    }
    throw error;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const known = new Set(['--check', '--stdout']);
  const unknown = args.filter((argument) => !known.has(argument));
  if (unknown.length > 0) {
    throw new Error(
      `Unknown argument${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}\n` +
        'Usage: node mobile/scripts/sync_theme_tokens.mjs [--check] [--stdout]',
    );
  }
  const checkOnly = args.includes('--check');
  const printOnly = args.includes('--stdout');

  const [baseCss, platformCss, gradientCss] = await Promise.all(SOURCE_FILES.map(readSource));
  const generated = generateModule(baseCss, platformCss, gradientCss);

  if (printOnly) {
    process.stdout.write(generated);
    return;
  }

  const absoluteOutput = join(REPO_ROOT, OUTPUT_FILE);
  if (checkOnly) {
    /** @type {string | null} */
    let current = null;
    try {
      current = await readFile(absoluteOutput, 'utf8');
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    }
    if (current === generated) {
      console.log(`theme tokens are up to date: ${OUTPUT_FILE}`);
      return;
    }
    if (current === null) {
      console.error(`theme tokens are missing: ${OUTPUT_FILE}`);
    } else {
      console.error(`theme tokens have drifted from the CSS source: ${OUTPUT_FILE}`);
      console.error(firstDifference(current, generated));
    }
    console.error('Run: node mobile/scripts/sync_theme_tokens.mjs');
    process.exitCode = 1;
    return;
  }

  await mkdir(dirname(absoluteOutput), { recursive: true });
  await writeFile(absoluteOutput, generated, 'utf8');
  console.log(`wrote ${OUTPUT_FILE}: ${generated.split('\n').length - 1} lines from ${SOURCE_FILES.length} sheets`);
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`sync_theme_tokens: ${message}`);
  process.exitCode = 1;
});
