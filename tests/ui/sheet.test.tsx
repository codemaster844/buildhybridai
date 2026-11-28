import { beforeAll, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/preact';
import { useState } from 'preact/hooks';
import { Sheet } from '../../src/ui/Sheet';
import { loadUiSdk } from '../../src/ui/sdk/load';

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Export CSV
      </button>
      {open && (
        <Sheet
          id="csv"
          title="CSV file"
          onClose={() => setOpen(false)}
          actions={
            <button type="button" onClick={() => setOpen(false)}>
              Done
            </button>
          }
        >
          <p>report_id,created_utc</p>
        </Sheet>
      )}
    </>
  );
}

const tick = () => new Promise((r) => setTimeout(r, 0));
const opener = () => screen.getByRole('button', { name: 'Export CSV' });

async function openSheet() {
  opener().focus();
  fireEvent.click(opener());
  const dialog = await screen.findByRole('dialog', { name: 'CSV file' });
  await tick();
  return dialog;
}

beforeAll(async () => {
  expect(await loadUiSdk()).toBe(true);
});

it('opens as a modal dialog named by its title, with focus on its close button', async () => {
  render(<Harness />);
  const dialog = await openSheet();
  expect(dialog.getAttribute('aria-modal')).toBe('true');
  expect(screen.getAllByRole('heading', { name: 'CSV file' })).toHaveLength(1);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Close' }));
});

for (const [how, close] of [
  ['Escape', (d: HTMLElement) => fireEvent.keyDown(document.activeElement ?? d, { key: 'Escape', bubbles: true })],
  ['the close button', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
  ['Done (the owner unmounts it)', () => fireEvent.click(screen.getByRole('button', { name: 'Done' }))],
  ['a press beside the panel', (d: HTMLElement) => fireEvent.click(d.closest('ui-dialog-content')!)],
] as const) {
  it(`closes with ${how}, and focus goes back to the button that opened it`, async () => {
    render(<Harness />);
    const dialog = await openSheet();
    close(dialog);
    // The owner's state follows (it unmounts the sheet), so the same button opens it again.
    await waitFor(() => expect(document.querySelector('ui-dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(opener()));
    close(await openSheet());
    await waitFor(() => expect(document.querySelector('ui-dialog')).toBeNull());
  });
}
