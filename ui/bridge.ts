import type { State, Action } from "../src/shared"

declare global {
  interface Window {
    quack: {
      onMessage(fn: (message: State) => void): void
      postMessage(action: Action & { key: number }): void
    }
  }
}

let key = 0
export function selectSession(id: number) { key = id }
export function post(action: Action) {
  window.quack.postMessage({ ...action, key })
}
