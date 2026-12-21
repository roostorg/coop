import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import PolicyDropdown from './PolicyDropdown';

it('shows an expander only for policies with children and keeps children selectable', async () => {
  const onChange = vi.fn();
  render(
    <PolicyDropdown
      policies={[
        { id: 'leaf', name: 'Spam' },
        { id: 'group', name: 'Fraud' },
        { id: 'child', name: 'Impersonation', parentId: 'group' },
      ]}
      selectedPolicyIds={undefined}
      multiple={false}
      onChange={onChange}
    />,
  );
  fireEvent.mouseDown(screen.getByRole('combobox'));
  const expand = await screen.findByLabelText('caret-down');
  fireEvent.click(expand);
  fireEvent.click(await screen.findByText('Impersonation'));
  expect(onChange.mock.calls[0][0]).toBe('child');
});
