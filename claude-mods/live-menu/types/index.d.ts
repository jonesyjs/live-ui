export type Editor = { file: string; relative: string; language: string; selection: string | null; selectionLines: number[] | null }
export type View = { file: string; title: string; mtimeMs: number }
export type Snapshot = { editor: Editor | null; views: View[]; isServerUp: boolean }

declare module 'claude-code' {
  interface PluginState {
    'live-menu': { snap: Snapshot }
  }
}
