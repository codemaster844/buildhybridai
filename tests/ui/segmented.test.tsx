import { beforeAll, describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { useState } from 'preact/hooks';
import { Segmented } from '../../src/ui/parts';
import { loadUiSdk, uiSdkReady } from '../../src/ui/sdk/load';

const OPTIONS = [
  { value: 'en', label: 'English' },
  { value: 'es', label: 'Español' },
  { value: 'fr', label: 'Français' },
] as const;
type Lang = (typeof OPTIONS)[number]['value'];

function Harness({ accept = () => true, onChange }: { accept?: (v: Lang) => boolean; onChange?: (v: Lang) => void }) {
  const [v, setV] = useState<Lang>('en');
  return (
    <Segmented<Lang>
      label="Note language"
      value={v}
      options={[...OPTIONS]}
      onChange={(next) => {
        onChange?.(next);
        if (accept(next)) setV(next);
      }}
    />
  );
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const radio = (name: string) => screen.getByRole('radio', { name });
const checked = () => screen.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true').map((r) => r.textContent);

describe('Segmented on ui-sdk (upgraded)', () => {
  beforeAll(async () => {
    expect(await loadUiSdk()).toBe(true);
    expect(uiSdkReady.value).toBe(true);
  });

  it('is a named radio group whose checked item follows the value', async () => {
    render(<Harness />);
    await tick();
    expect(screen.getByRole('radiogroup', { name: 'Note language' })).toBeTruthy();
    expect(checked()).toEqual(['English']);
    expect(radio('English').classList.contains('is-on')).toBe(true);
  });

  it('a click changes the value once', async () => {
    const calls: Lang[] = [];
    render(<Harness onChange={(v) => calls.push(v)} />);
    await tick();
    fireEvent.click(radio('Español'));
    await waitFor(() => expect(checked()).toEqual(['Español']));
    expect(calls).toEqual(['es']);
    expect(radio('Español').classList.contains('is-on')).toBe(true);
    expect(radio('English').classList.contains('is-on')).toBe(false);
  });

  it('one tab stop, and arrow keys check the next item', async () => {
    render(<Harness />);
    await tick();
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('tabindex'))).toEqual(['0', '-1', '-1']);
    radio('English').focus();
    fireEvent.keyDown(radio('English'), { key: 'ArrowRight', bubbles: true });
    await waitFor(() => expect(checked()).toEqual(['Español']));
    expect(document.activeElement).toBe(radio('Español'));
    expect(screen.getAllByRole('radio').map((r) => r.getAttribute('tabindex'))).toEqual(['-1', '0', '-1']);
    fireEvent.keyDown(radio('Español'), { key: 'ArrowLeft', bubbles: true });
    await waitFor(() => expect(checked()).toEqual(['English']));
  });

  it('a change the app refuses leaves the checked item where the app keeps it', async () => {
    const calls: Lang[] = [];
    render(<Harness accept={(v) => v !== 'fr'} onChange={(v) => calls.push(v)} />);
    await tick();
    fireEvent.click(radio('Français'));
    await tick();
    await tick();
    expect(calls).toEqual(['fr']);
    expect(checked()).toEqual(['English']);
    expect(radio('Français').classList.contains('is-on')).toBe(false);
  });
});
