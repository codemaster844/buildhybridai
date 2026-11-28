import { describe, expect, it } from 'vitest';
import type { EngineRequest, EngineResult, InferenceEngine } from '../../src/ai/engine';
import { TRAPPED_CHECK, trappedCheckText } from '../../src/ai/tasks';
import { checkTrapped } from '../../src/ai/trappedCheck';
import { scriptedRespond } from '../../src/demo/scripted';

const IMG = { mimeType: 'image/jpeg' as const, base64: 'AAAA' };

/** A device that answers the check with each of `answers` in turn (a value, or an error to throw). */
function device(answers: (boolean | Error | 'hang' | EngineResult)[]) {
  const calls: EngineRequest[] = [];
  const engine: InferenceEngine = {
    async deviceAvailability() {
      return 'available';
    },
    async initializeDevice() {},
    async generate(req) {
      calls.push(req);
      const a = answers[calls.length - 1];
      if (a === 'hang') return new Promise<EngineResult>(() => {});
      if (a instanceof Error) throw a;
      if (typeof a === 'object') return a;
      return { text: JSON.stringify({ trapped: a, quote: '' }), source: 'on_device', cloudBytes: 0 };
    },
  };
  return { engine, calls };
}

const input = { note: 'Spoke with Maria (78) at the door. On oxygen concentrator.', images: [IMG], cloudModel: 'm' };

describe('checkTrapped: an on-device "trapped", asked again on the device', () => {
  it('asks Gemini Nano on the device alone, in its own session, with the same photos', async () => {
    const { engine, calls } = device([true]);
    await checkTrapped(engine, { ...input, inputLanguage: 'es' });
    expect(calls[0]).toMatchObject({ task: 'triage', variant: 'trapped-check', mode: 'only_on_device', system: TRAPPED_CHECK.system, schema: TRAPPED_CHECK.schema, images: [IMG], inputLanguage: 'es' });
    expect(calls[0].text).toBe('Field note: Spoke with Maria (78) at the door. On oxygen concentrator.\nIs anyone trapped?');
  });

  it('keeps the tag on the first yes', async () => {
    const { engine, calls } = device([true]);
    expect(await checkTrapped(engine, input)).toMatchObject({ kept: true, asks: 1 });
    expect(calls).toHaveLength(1);
  });

  it('a no, then a yes: kept', async () => {
    const { engine } = device([false, true]);
    expect(await checkTrapped(engine, input)).toMatchObject({ kept: true, asks: 2 });
  });

  it('drops the tag only when both answers say nobody is trapped', async () => {
    const { engine, calls } = device([false, false]);
    expect(await checkTrapped(engine, input)).toMatchObject({ kept: false, asks: 2 });
    expect(calls).toHaveLength(2);
  });

  it('any failure keeps the tag: an error, an answer that is not JSON, an answer from the cloud', async () => {
    expect(await checkTrapped(device([new Error('device lost')]).engine, input)).toMatchObject({ kept: true, asks: 1 });
    expect(await checkTrapped(device([false, new Error('busy')]).engine, input)).toMatchObject({ kept: true, asks: 2 });
    expect(await checkTrapped(device([{ text: 'No one.', source: 'on_device', cloudBytes: 0 }]).engine, input)).toMatchObject({ kept: true });
    expect(await checkTrapped(device([{ text: '{"trapped":false}', source: 'in_cloud', cloudBytes: 9 }]).engine, input)).toMatchObject({ kept: true });
  });

  it('a device that never answers: kept after the timeout, and the call is told to stop', async () => {
    const { engine, calls } = device(['hang']);
    expect(await checkTrapped(engine, input, { timeoutMs: 20 })).toMatchObject({ kept: true, asks: 1 });
    expect(calls[0].signal?.aborted).toBe(true);
  });

  it('stopped by the volunteer: kept', async () => {
    const stop = new AbortController();
    const { engine } = device(['hang']);
    const run = checkTrapped(engine, { ...input, signal: stop.signal });
    stop.abort();
    expect(await run).toMatchObject({ kept: true });
  });

  it('counts its own time', async () => {
    let t = 1000;
    const { engine } = device([false, false]);
    const now = () => (t += 700);
    expect(await checkTrapped(engine, input, { now })).toMatchObject({ ms: 700 });
  });
});

describe('TRAPPED_CHECK on the scripted model (demo build and e2e)', () => {
  const ask = (note: string) => TRAPPED_CHECK.parse(scriptedRespond(TRAPPED_CHECK.system, trappedCheckText(note)));
  it("answers with its assessment's own rule, on the note alone (not the question's word)", () => {
    expect(ask('neighbors say James (64) trapped upstairs!!')).toBe(true);
    expect(ask('Un señor atrapado en el segundo piso')).toBe(true);
    expect(ask("Spoke with Maria (78) at the door. On oxygen concentrator.")).toBe(false);
    expect(ask('')).toBe(false);
  });
  it('parses only a true or false answer', () => {
    expect(() => TRAPPED_CHECK.parse('{"trapped":"no"}')).toThrow();
    expect(() => TRAPPED_CHECK.parse('Nobody.')).toThrow();
  });
});
