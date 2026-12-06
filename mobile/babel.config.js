/**
 * Babel config for Metro and Vitest.
 *
 * `babel-preset-expo` normally injects the Reanimated worklets Babel plugin on
 * its own (SDK 54+). The plugin is listed here explicitly so the transform is
 * part of this repo's config rather than an implicit dependency of the
 * installed preset: Reanimated 4 moved its Babel entrypoint from
 * `react-native-reanimated/plugin` to `react-native-worklets/plugin`, and both
 * must stay pinned to the SDK 58 pair (reanimated 4.8.x / worklets 0.14.x).
 * The preset's automatic injection is switched off for the same two options so
 * the plugin runs exactly once, and runs last as Reanimated requires.
 *
 * @type {import('@babel/core').TransformOptions}
 */
module.exports = function babelConfig(api) {
  api.cache(true)

  return {
    presets: [
      [
        'babel-preset-expo',
        {
          // The explicit `react-native-worklets/plugin` below replaces the
          // preset's auto-injection; set both switches so the preset neither
          // adds worklets nor falls back to the legacy reanimated entrypoint.
          worklets: false,
          reanimated: false,
        },
      ],
    ],
    plugins: ['react-native-worklets/plugin'],
  }
}
