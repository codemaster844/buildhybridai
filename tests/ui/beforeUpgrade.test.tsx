import { expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/preact';
import { useState } from 'preact/hooks';
import { Segmented, SwitchField } from '../../src/ui/parts';
import { isDefined } from '../../src/ui/sdk/load';

// This file never loads ui-sdk: the controls must work while its chunk is on its way (or failed).
it('before ui-sdk loads, the native buttons inside the segmented control still change the value', () => {
  function Harness() {
    const [v, setV] = useState<'a' | 'b'>('a');
    return (
      <>
        <Segmented
          label="Format"
          value={v}
          onChange={setV}
          options={[
            { value: 'a', label: 'ICS 213' },
            { value: 'b', label: 'One text' },
          ]}
        />
        <output>{v}</output>
      </>
    );
  }
  render(<Harness />);
  expect(isDefined('ui-segmented-control')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'One text' }));
  expect(screen.getByRole('status').textContent).toBe('b');
  expect(screen.getByRole('button', { name: 'One text' }).classList.contains('is-on')).toBe(true);
});

it('before ui-sdk loads, a click on the switch or its label still toggles it', () => {
  function Harness() {
    const [on, setOn] = useState(false);
    return (
      <>
        <SwitchField label="Simulate offline" description="No cloud AI." checked={on} onChange={setOn} />
        <output>{String(on)}</output>
      </>
    );
  }
  const { container } = render(<Harness />);
  expect(isDefined('ui-switch')).toBe(false);
  fireEvent.click(container.querySelector('ui-switch')!);
  expect(screen.getByRole('status').textContent).toBe('true');
  fireEvent.click(screen.getByText('Simulate offline'));
  expect(screen.getByRole('status').textContent).toBe('false');
  fireEvent.click(screen.getByText('No cloud AI.'));
  expect(screen.getByRole('status').textContent).toBe('false');
});
