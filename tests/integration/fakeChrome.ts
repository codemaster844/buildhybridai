/**
 * A scripted stand-in for Chrome's Prompt API (`window.LanguageModel`), used to exercise the REAL
 * Firebase AI Logic SDK's on-device path in tests. It records every call so tests can assert on
 * exactly what the SDK passed to the browser model.
 */
export interface FakeSessionCall {
  contents: unknown;
  options: unknown;
  streaming: boolean;
}

export interface FakeLanguageModel {
  availabilityValue: string;
  availabilityCalls: unknown[];
  createCalls: Record<string, unknown>[];
  promptCalls: FakeSessionCall[];
  /** Produce the model's reply. Throw to simulate an on-device failure. */
  respond: (call: FakeSessionCall) => string;
  downloadSteps: number[];
  /** When set, a streamed reply sends its first chunk, then fails with this (as Chrome's stream can). */
  streamError?: unknown;
  /** When set and it returns a promise, a prompt runs until that settles (a slow or hung Gemini Nano). */
  hold?: (call: FakeSessionCall) => Promise<void> | undefined;
  /** Session numbers as made, and what happened to them in order: `prompt s1`, `answer s1`, `destroy s1`. */
  sessions: number[];
  log: string[];
  availability(options?: unknown): Promise<string>;
  create(options?: Record<string, unknown>): Promise<unknown>;
}

export function installFakeLanguageModel(win: Record<string, unknown>, respond: (call: FakeSessionCall) => string): FakeLanguageModel {
  const lm: FakeLanguageModel = {
    availabilityValue: 'available',
    availabilityCalls: [],
    createCalls: [],
    promptCalls: [],
    respond,
    downloadSteps: [],
    sessions: [],
    log: [],
    async availability(options) {
      lm.availabilityCalls.push(options);
      return lm.availabilityValue;
    },
    async create(options = {}) {
      lm.createCalls.push(options);
      const monitor = options.monitor as ((m: unknown) => void) | undefined;
      if (monitor && lm.downloadSteps.length) {
        const listeners: ((e: { loaded: number }) => void)[] = [];
        monitor({
          addEventListener: (_t: string, l: (e: { loaded: number }) => void) => listeners.push(l),
          removeEventListener: () => {},
        });
        for (const loaded of lm.downloadSteps) listeners.forEach((l) => l({ loaded }));
        lm.availabilityValue = 'available';
      }
      // destroy() rejects a prompt still running with an AbortError: what MDN and the Prompt API
      // explainer say Chrome does (a web search's summary; the pages can't be read from the build
      // box). `hold` keeps a prompt running until the test lets it answer.
      let destroyed = false;
      const stops = new Set<(e: unknown) => void>();
      const destroyedError = () => new DOMException('The model execution session has been destroyed.', 'AbortError');
      const session = lm.sessions.length + 1;
      lm.sessions.push(session);
      return {
        async prompt(contents: unknown, opts: unknown) {
          const call = { contents, options: opts, streaming: false };
          lm.promptCalls.push(call);
          lm.log.push(`prompt s${session}`);
          if (destroyed) throw destroyedError();
          const held = lm.hold?.(call);
          if (held)
            await new Promise<void>((resolve, reject) => {
              stops.add(reject);
              held.then(resolve, reject).finally(() => stops.delete(reject));
            });
          const text = lm.respond(call);
          lm.log.push(`answer s${session}`);
          return text;
        },
        promptStreaming(contents: unknown, opts: unknown) {
          const call = { contents, options: opts, streaming: true };
          lm.promptCalls.push(call);
          const text = lm.respond(call);
          const chunks = text.match(/.{1,12}/gs) ?? [''];
          return new ReadableStream<string>({
            start(controller) {
              if (lm.streamError !== undefined) {
                controller.enqueue(chunks[0]);
                controller.error(lm.streamError);
                return;
              }
              for (const c of chunks) controller.enqueue(c);
              controller.close();
            },
          });
        },
        destroy() {
          lm.log.push(`destroy s${session}`);
          destroyed = true;
          for (const stop of [...stops]) stop(destroyedError());
          stops.clear();
        },
      };
    },
  };
  win.LanguageModel = lm;
  // In jsdom, `window` (read by the SDK) and `globalThis` can be different objects.
  if (typeof window !== 'undefined') (window as unknown as Record<string, unknown>).LanguageModel = lm;
  (globalThis as unknown as Record<string, unknown>).LanguageModel = lm;
  return lm;
}

export function uninstallFakeLanguageModel(win: Record<string, unknown>): void {
  delete win.LanguageModel;
  if (typeof window !== 'undefined') delete (window as unknown as Record<string, unknown>).LanguageModel;
  delete (globalThis as unknown as Record<string, unknown>).LanguageModel;
}

export interface CloudCall {
  url: string;
  body: Record<string, unknown>;
  /** The body as sent, to measure what left the device. */
  raw: string;
  /** The request's signal, to check that a request Lantern gave up on was really cancelled. */
  signal?: AbortSignal | null;
}

/** Intercept the Gemini endpoint used by Firebase AI Logic; pass data: URLs through. */
export function interceptCloud(
  realFetch: typeof fetch,
  reply: (
    call: CloudCall,
  ) =>
    | { text: string }
    | { status: number; message: string; details?: unknown[]; statusText?: string }
    | { json: unknown }
    // A connection that says online and then carries nothing: 200 and the headers arrive, then
    // `first` (the start of a body, or one streamed piece of text), then nothing more. `drop`
    // instead cuts the connection right after it.
    | { stallAfter: string; drop?: boolean }
    | 'network-down'
    | 'hang',
): { calls: CloudCall[]; fetch: typeof fetch } {
  const calls: CloudCall[] = [];
  const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith('data:')) return realFetch(input, init);
    if (!url.includes('firebasevertexai.googleapis.com')) throw new TypeError(`Unexpected fetch in test: ${url}`);
    const raw = String(init?.body ?? '{}');
    const body = JSON.parse(raw);
    const call = { url, body, raw, signal: init?.signal };
    calls.push(call);
    const r = reply(call);
    if (r === 'network-down') throw new TypeError('Failed to fetch');
    if (r === 'hang') {
      // Like a server that never answers: settles only when the SDK aborts the request.
      return new Promise<Response>((_, reject) => {
        const signal = init?.signal;
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    if ('stallAfter' in r) {
      const streamed = url.includes(':streamGenerateContent');
      const first = streamed ? `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: r.stallAfter }] }, index: 0 }] })}\r\n\r\n` : r.stallAfter;
      const drop = r.drop;
      const signal = init?.signal;
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(new TextEncoder().encode(first));
          if (drop) setTimeout(() => c.error(new TypeError('network error')), 10);
          // As in a browser: cancelling the request errors its body.
          signal?.addEventListener('abort', () => c.error(signal.reason), { once: true });
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': streamed ? 'text/event-stream' : 'application/json' } });
    }
    if ('json' in r) return new Response(JSON.stringify(r.json), { status: 200, headers: { 'content-type': 'application/json' } });
    if ('status' in r) {
      return new Response(JSON.stringify({ error: { code: r.status, message: r.message, status: 'UNAVAILABLE', ...(r.details ? { details: r.details } : {}) } }), {
        status: r.status,
        statusText: r.statusText ?? '',
        headers: { 'content-type': 'application/json' },
      });
    }
    const payload = { candidates: [{ content: { role: 'model', parts: [{ text: r.text }] }, finishReason: 'STOP', index: 0 }] };
    if (url.includes(':streamGenerateContent')) {
      const pieces = r.text.match(/.{1,16}/gs) ?? [''];
      const sse = pieces
        .map((p) => `data: ${JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: p }] }, index: 0 }] })}\r\n\r\n`)
        .join('');
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { calls, fetch: fake };
}
