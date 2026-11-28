import { beforeAll, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { useState } from 'preact/hooks';
import { SwitchField } from '../../src/ui/parts';
import { loadUiSdk } from '../../src/ui/sdk/load';

function Harness({ accept = () => true, onChange }: { accept?: (on: boolean) => boolean; onChange?: (on: boolean) => void }) {
  const [on, setOn] = useState(false);
  return (
    <SwitchField
      label="Simulate offline"
      description="No cloud AI; Firestore queues writes locally."
      checked={on}
      onChange={(next) => {
        onChange?.(next);
        if (accept(next)) setOn(next);
      }}
    />
  );
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const sw = () => screen.getByRole('switch', { name: 'Simulate offline' });

beforeAll(async () => {
  expect(await loadUiSdk()).toBe(true);
});

it('is a switch named by its label and described by its description', async () => {
  render(<Harness />);
  await tick();
  expect(sw().getAttribute('aria-checked')).toBe('false');
  const describedBy = sw().getAttribute('aria-describedby') ?? '';
  expect(describedBy).not.toBe('');
  expect(document.getElementById(describedBy)?.textContent).toMatch(/No cloud AI/);
  expect(sw().tabIndex).toBe(0);
});

it('a click, Space and a click on the label each toggle it once', async () => {
  const calls: boolean[] = [];
  render(<Harness onChange={(v) => calls.push(v)} />);
  await tick();
  fireEvent.click(sw());
  await waitFor(() => expect(sw().getAttribute('aria-checked')).toBe('true'));
  expect(sw().hasAttribute('data-checked')).toBe(true);
  sw().focus();
  fireEvent.keyDown(sw(), { key: ' ', code: 'Space', bubbles: true });
  fireEvent.keyUp(sw(), { key: ' ', code: 'Space', bubbles: true });
  await waitFor(() => expect(sw().getAttribute('aria-checked')).toBe('false'));
  fireEvent.click(screen.getByText('Simulate offline'));
  await waitFor(() => expect(sw().getAttribute('aria-checked')).toBe('true'));
  expect(calls).toEqual([true, false, true]);
});

it('a change the app refuses leaves it off', async () => {
  const calls: boolean[] = [];
  render(<Harness accept={() => false} onChange={(v) => calls.push(v)} />);
  await tick();
  fireEvent.click(sw());
  await tick();
  await tick();
  expect(calls).toEqual([true]);
  expect(sw().getAttribute('aria-checked')).toBe('false');
});
