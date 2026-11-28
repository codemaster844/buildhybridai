import { createAgent, registerTools } from '@ui-sdk/web/agent';

/**
 * Lantern's agent bridge: an AI agent can read the ui-sdk controls on the page and use them
 * (fill the field note, pick the note language, press Assess damage, switch views), the same way a
 * person does, and the app's own checks still apply. A browser with WebMCP (`document.modelContext`)
 * gets the bridge's three tools, snapshot, query and act; in the console it is `lanternAgent`.
 *
 * What an agent may never do alone: anything marked `data-agent-confirm`, which is every answer
 * that sends a photo to the cloud. Lantern has no ask-the-person prompt for agents (and no
 * window.confirm), so those steps always fail with "Needs a person", and the agent is told to let
 * the person press the button. The field note is `data-agent-secret`: an agent can type into it but
 * never reads it back, since it can hold names before redaction.
 *
 * One bridge per page (it has no destroy): created after ui-sdk's elements, from load.ts.
 */

type Bridge = ReturnType<typeof createAgent>;
type Options = Parameters<typeof createAgent>[0];
type Step = Parameters<NonNullable<NonNullable<Options>['allow']>>[0];

/** WebMCP's `allow`: everything an agent may do alone, and the same "Needs a person" answer the bridge gives. */
export function webMcpAllow(step: Step): boolean {
  if (step.confirm) {
    // Throwing (not returning false) keeps the bridge's own wording; false would read "The app refused".
    throw new Error(`Needs a person: "${step.confirm}". Ask them to press it themselves.`);
  }
  return true;
}

let bridge: Bridge | undefined;

/**
 * Creates the bridge once and registers the WebMCP tools. Later calls return the same bridge, so a
 * test can start it first with its own `allow`. With no `allow` (the app), marked steps need a person.
 */
export function startAgent(options?: Options): Bridge {
  if (bridge) return bridge;
  bridge = createAgent(options);
  registerTools(bridge, { allow: webMcpAllow });
  (globalThis as { lanternAgent?: Bridge }).lanternAgent = bridge;
  return bridge;
}
