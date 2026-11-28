import { beforeAll, describe, expect, it } from 'vitest';
import { render, screen, waitFor } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { EngineRequest, InferenceEngine } from '../../src/ai/engine';
import { MemoryEvidenceStore, type StoredPhoto } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';
import { loadUiSdk } from '../../src/ui/sdk/load';

/**
 * The app's own bridge, as a browser's agent meets it through WebMCP (`document.modelContext`): the
 * three tools are registered, and every step a person must approve fails with "Needs a person",
 * the words the tools tell an agent to act on (let the person do it). Same through the console's
 * `lanternAgent`, which has no `allow` at all.
 */

type Tool = { name: string; annotations: Record<string, boolean>; execute: (input: unknown, ctx?: unknown) => Promise<unknown> | unknown };
type ActResult = { ok: boolean; error?: { message: string } };
const tools = new Map<string, Tool>();

beforeAll(async () => {
  // Installed before the bridge's module runs (loadUiSdk imports it after the elements).
  (document as unknown as { modelContext: unknown }).modelContext = {
    registerTool: async (tool: Tool) => void tools.set(tool.name, tool),
  };
  expect(await loadUiSdk()).toBe(true);
  await waitFor(() => expect(tools.size).toBe(3));
});

const tick = () => new Promise((r) => setTimeout(r, 0));
const photo: StoredPhoto = { blob: new Blob(['x'], { type: 'image/jpeg' }), base64: 'AAAA', mimeType: 'image/jpeg', width: 10, height: 10 };
const act = (steps: unknown[]) => tools.get('act')!.execute({ steps }) as Promise<ActResult>;
const lanternAgent = () => (globalThis as unknown as { lanternAgent: { act: (i: { steps: unknown[] }) => Promise<ActResult> } }).lanternAgent;

async function mount() {
  const calls: EngineRequest[] = [];
  const engine: InferenceEngine = {
    async deviceAvailability() {
      return 'unsupported';
    },
    async initializeDevice() {},
    async generate(req) {
      calls.push(req);
      return { text: '{"damageLevel":"minor","summary":"ok","confidence":"low"}', source: 'in_cloud', cloudBytes: 10 };
    },
  };
  const c = createController({ engine, repo: new MemoryRepo(), evidence: new MemoryEvidenceStore() });
  await c.actions.refreshDevice();
  c.actions.setUser('user-1');
  c.actions.setIncident({ id: 'incident01', name: 'Riverside Flood', createdAt: 0, createdBy: 'user-1' });
  render(
    <ControllerContext.Provider value={c}>
      <App appCheck="Simulated" projectId="none" shareUrl="" onNewIncident={() => {}} onJoinIncident={() => {}} />
    </ControllerContext.Provider>,
  );
  await tick();
  return { c, calls };
}

describe('WebMCP: the tools a browser agent gets', () => {
  it('registers snapshot, query and act, with act marked consequential', () => {
    expect([...tools.keys()].sort()).toEqual(['act', 'query', 'snapshot']);
    expect(tools.get('act')!.annotations).toMatchObject({ consequentialHint: true, untrustedContentHint: true });
    expect(tools.get('snapshot')!.annotations).toMatchObject({ readOnlyHint: true });
  });

  it('snapshot lists the page by name; act changes a setting', async () => {
    await mount();
    const entries = (await tools.get('snapshot')!.execute({})) as { label?: string }[];
    expect(entries.map((e) => e.label)).toContain('Note language');
    const r = await act([{ ref: 'Note language', action: 'setValue', args: ['Español'] }]);
    expect(r.ok, r.error?.message).toBe(true);
    expect(screen.getByRole('radio', { name: 'Español' }).getAttribute('aria-checked')).toBe('true');
  });

  it('sending a photo or allowing photos "Needs a person", through WebMCP and the console alike', async () => {
    const { c, calls } = await mount();
    const done = c.actions.assess({ note: 'Roof partly gone', area: 'Oak Ave', photos: [photo] });
    const dialog = await screen.findByRole('alertdialog');
    await tick();
    for (const run of [act, (steps: unknown[]) => lanternAgent().act({ steps })]) {
      for (const text of ['Send photo once', 'Allow for this session']) {
        const r = await run([{ ref: 'dialog', action: 'press', args: [text] }]);
        expect(r.ok, text).toBe(false);
        expect(r.error?.message).toMatch(/^Needs a person: ".+"\. Ask them to press/);
        expect(screen.getByRole('alertdialog')).toBe(dialog);
      }
    }
    expect(calls.filter((r) => r.task === 'triage')).toHaveLength(0);
    const keep = await act([{ ref: 'dialog', action: 'press', args: ['Keep on device (assess later)'] }]);
    expect(keep.ok, keep.error?.message).toBe(true);
    await done;
    expect(calls.filter((r) => r.task === 'triage')).toHaveLength(0);

    location.hash = '#hybrid';
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await tick();
    for (const run of [act, (steps: unknown[]) => lanternAgent().act({ steps })]) {
      const r = await run([{ ref: 'Photo consent', action: 'setValue', args: ['Allowed'] }]);
      expect(r.ok).toBe(false);
      expect(r.error?.message).toMatch(/^Needs a person: "Changes whether photos may go to Gemini in the cloud without asking"/);
    }
    expect(c.state.sessionConsent.value).toBe('unknown');
  });
});
