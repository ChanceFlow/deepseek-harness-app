/**
 * Expo entry point for the DSH mobile shell.
 *
 * `registerRootComponent` installs the component as Expo's app root and makes
 * the module the bundle's entry graph when `package.json#main` points here.
 */
import { registerRootComponent } from 'expo'

import App from './src/App'

registerRootComponent(App)
