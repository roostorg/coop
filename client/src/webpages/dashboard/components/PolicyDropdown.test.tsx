import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import PolicyDropdown from './PolicyDropdown';

const policies = [
  { id: 'leaf', name: 'Spam' },
  { id: 'group', name: 'Fraud' },
  { id: 'child', name: 'Impersonation', parentId: 'group' },
];

function openDropdown(onChange = vi.fn()) {
  render(
    <PolicyDropdown
      policies={policies}
      selectedPolicyIds={undefined}
      multiple={false}
      onChange={onChange}
    />,
  );
  fireEvent.mouseDown(screen.getByRole('combobox'));
  return onChange;
}

async function switcherFor(policyName: string) {
  const title = await screen.findByText(policyName);
  const switcher = title
    .closest('.ant-select-tree-treenode')
    ?.querySelector('.ant-select-tree-switcher');
  if (switcher == null) {
    throw new Error(`No tree switcher found for ${policyName}`);
  }
  return switcher;
}

describe('PolicyDropdown', () => {
  it('shows an expander for policies with children', async () => {
    openDropdown();
    expect(await switcherFor('Fraud')).not.toBeEmptyDOMElement();
  });

  it('shows nothing beside policies without children', async () => {
    openDropdown();
    expect(await switcherFor('Spam')).toBeEmptyDOMElement();
  });

  it('keeps child policies selectable after expanding their group', async () => {
    const onChange = openDropdown();
    fireEvent.click(await switcherFor('Fraud'));
    fireEvent.click(await screen.findByText('Impersonation'));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]?.[0]).toBe('child');
  });
});
