import { signal } from '@preact/signals';

export const uiSdkReady = signal(false);

let loading: Promise<boolean> | undefined;

// ui-sdk upgrades markup Preact has already rendered, so it loads after first paint, off the
// slow-network critical path (npm run test:perf). The native buttons inside its parts work before.
// The agent bridge (ui-sdk-agent.ts) follows in a chunk of its own; the app never waits for it.
export function loadUiSdk(): Promise<boolean> {
  loading ??= import('./ui-sdk').then(
    () => {
      uiSdkReady.value = true;
      import('./ui-sdk-agent').then(
        (m) => m.startAgent(),
        (err: unknown) => console.warn('[lantern] the agent bridge did not load.', err),
      );
      return true;
    },
    (err: unknown) => {
      console.warn('[lantern] ui-sdk did not load; native controls stay in use.', err);
      loading = undefined;
      return false;
    },
  );
  return loading;
}

export const isDefined = (tag: string) => typeof customElements !== 'undefined' && customElements.get(tag) !== undefined;
