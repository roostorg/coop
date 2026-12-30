import { TooltipProvider } from '@/coop-ui/Tooltip';
import { fireEvent, render, screen } from '@testing-library/react';
import { HelmetProvider } from 'react-helmet-async';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { GQLUserPermission } from '../../../graphql/generated';
import BulkActioningDashboard from './BulkActioningDashboard';

const bulkAction = vi.fn();

vi.mock('../../../graphql/generated', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../graphql/generated')>()),
  useGQLBulkActionsFormDataQuery: () => ({
    loading: false,
    data: {
      myOrg: {
        id: 'org-1',
        itemTypes: [{ id: 'item-type-1', name: 'Post' }],
        actions: [
          {
            id: 'action-1',
            name: 'Delete Post',
            parameters: [],
            itemTypes: [{ id: 'item-type-1' }],
          },
        ],
        policies: [],
        allowMultiplePoliciesPerAction: false,
      },
      me: { permissions: [GQLUserPermission.ManuallyActionContent] },
    },
  }),
  useGQLBulkActionExecutionMutation: () => [
    bulkAction,
    { loading: false, reset: vi.fn() },
  ],
}));

function renderDashboard() {
  return render(
    <HelmetProvider>
      <TooltipProvider>
        <MemoryRouter>
          <BulkActioningDashboard />
        </MemoryRouter>
      </TooltipProvider>
    </HelmetProvider>,
  );
}

async function selectOption(selector: Element, optionText: string) {
  fireEvent.mouseDown(selector);
  const options = await screen.findAllByText(optionText);
  fireEvent.click(options[options.length - 1]);
}

function uploadIdFile(file: File) {
  fireEvent.change(screen.getByLabelText('Upload a CSV file of Item IDs'), {
    target: { files: [file] },
  });
}

describe('BulkActioningDashboard', () => {
  beforeEach(() => {
    bulkAction.mockClear();
  });

  it('rejects files over 1 MB without loading them', async () => {
    renderDashboard();

    uploadIdFile(
      new File(['x'.repeat(1024 * 1024 + 1)], 'huge.csv', {
        type: 'text/csv',
      }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'huge.csv is larger than 1 MB.',
    );
    expect(screen.getByLabelText('Input IDs')).toHaveValue('');
  });

  it('shows an unreadable file error until the IDs are edited', async () => {
    renderDashboard();

    const unreadable = new File(['id-1'], 'broken.csv', { type: 'text/csv' });
    unreadable.text = async () => {
      throw new Error('read failed');
    };
    uploadIdFile(unreadable);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not read broken.csv.',
    );

    fireEvent.change(screen.getByLabelText('Input IDs'), {
      target: { value: 'id-1' },
    });

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the existing IDs when a quoted field is unterminated', async () => {
    renderDashboard();
    const input = screen.getByLabelText('Input IDs');
    fireEvent.change(input, { target: { value: 'original' } });
    uploadIdFile(new File(['id-1,"id-2'], 'broken.csv', { type: 'text/csv' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not read broken.csv.',
    );
    expect(input).toHaveValue('original');
  });

  it('refuses a file whose values contain commas or spaces', async () => {
    renderDashboard();

    uploadIdFile(
      new File(['"id-1,id-2",id-3\n'], 'ids.csv', { type: 'text/csv' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      `ids.csv contains "id-1,id-2". Item IDs can't contain commas or spaces.`,
    );
    expect(screen.getByLabelText('Input IDs')).toHaveValue('');
  });

  it('warns when a file has more Item IDs than can be submitted', async () => {
    renderDashboard();

    const ids = Array.from({ length: 1001 }, (_, i) => `id-${i}`);
    uploadIdFile(new File([ids.join('\n')], 'ids.csv', { type: 'text/csv' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Loaded 1001 IDs from ids.csv. You can submit up to 1000 at a time.',
    );
    expect(screen.getByLabelText('Input IDs')).toHaveValue(ids.join('\n'));
  });

  it('runs the selected action on Item IDs uploaded from a CSV file', async () => {
    const { container } = renderDashboard();

    uploadIdFile(
      new File(['"id-1","id-2"\nid-3,\n'], 'ids.csv', { type: 'text/csv' }),
    );

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Loaded 3 IDs from ids.csv.',
    );
    expect(screen.getByLabelText('Input IDs')).toHaveValue('id-1\nid-2\nid-3');

    const [itemTypeSelector, actionSelector] = container.querySelectorAll(
      '.ant-select-selector',
    );
    await selectOption(itemTypeSelector, 'Post');
    await selectOption(actionSelector, 'Delete Post');

    fireEvent.click(
      screen.getByRole('button', { name: 'Execute Bulk Action' }),
    );

    expect(bulkAction).toHaveBeenCalledWith({
      variables: {
        input: expect.objectContaining({
          itemTypeId: 'item-type-1',
          actionIds: ['action-1'],
          itemIds: ['id-1', 'id-2', 'id-3'],
        }),
      },
    });
  });
});
