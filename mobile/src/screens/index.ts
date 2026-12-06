/**
 * The native screens barrel — the three destinations the root navigator
 * registers: Settings, the host editor (a form sheet) and the error-log viewer.
 *
 * The editor and the viewer also carry the shorter aliases the navigator's
 * screen names use, so `App.tsx` can import either spelling without drift.
 */

export { SettingsScreen } from './SettingsScreen';
export type { SettingsScreenProps } from './SettingsScreen';

export { HostEditorSheet, HostEditorSheet as HostEditorScreen } from './HostEditorSheet';
export type { HostEditorScreenProps } from './HostEditorSheet';

export { ErrorLogViewerScreen, ErrorLogViewerScreen as ErrorLogsScreen } from './ErrorLogViewerScreen';
export type { ErrorLogViewerScreenProps } from './ErrorLogViewerScreen';
