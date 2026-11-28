import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/preact';
import { createController } from '../../src/app/controller';
import type { InferenceEngine } from '../../src/ai/engine';
import { MemoryEvidenceStore } from '../../src/data/photos';
import { MemoryRepo } from '../../src/data/repo';
import { App } from '../../src/ui/App';
import { ControllerContext } from '../../src/ui/context';

/**
 * App Check's reCAPTCHA v3 badge is hidden in CSS (it sat on the phone tab bar). Google allows
 * that only when the page shows its notice instead, so the footer must carry it in that mode.
 */

const engine: InferenceEngine = {
  async deviceAvailability() {
    return 'available';
  },
  async initializeDevice() {},
  async generate() {
    return { text: '{}', source: 'on_device', cloudBytes: 0 };
  },
};

function mount(recaptcha: boolean) {
  const c = createController({ engine, repo: new MemoryRepo(), evidence: new MemoryEvidenceStore(), now: () => Date.UTC(2026, 10, 14, 15) });
  render(
    <ControllerContext.Provider value={c}>
      <App appCheck={recaptcha ? 'reCAPTCHA v3' : 'Debug token (local)'} recaptcha={recaptcha} projectId="demo-lantern" shareUrl="" onNewIncident={() => {}} onJoinIncident={() => {}} />
    </ControllerContext.Provider>,
  );
}

describe('reCAPTCHA notice', () => {
  it('is in the footer, with Google’s two links, when App Check runs on reCAPTCHA v3', () => {
    mount(true);
    const footer = screen.getByRole('contentinfo');
    expect(footer.textContent).toMatch(/This site is protected by reCAPTCHA and the Google Privacy Policy and Terms of Service apply\./);
    expect(screen.getByRole('link', { name: 'Privacy Policy' }).getAttribute('href')).toBe('https://policies.google.com/privacy');
    expect(screen.getByRole('link', { name: 'Terms of Service' }).getAttribute('href')).toBe('https://policies.google.com/terms');
  });

  it('is absent with a debug token (local development, e2e) or in the demo', () => {
    mount(false);
    expect(screen.getByRole('contentinfo').textContent).not.toMatch(/reCAPTCHA/);
  });
});
