import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

import EmptyDashboard from './EmptyDashboard';

function renderEmptyDashboard(props: {
  buttonDisabled: boolean;
  disabledTooltipTitle?: string;
}) {
  render(
    <MemoryRouter>
      <EmptyDashboard
        buttonLinkPath="form"
        buttonTitle="Create Widgets"
        dashboardName="Widgets"
        icon={<svg />}
        {...props}
      />
    </MemoryRouter>,
  );
  return screen.getByRole('button', { name: 'Create Widgets' });
}

describe('EmptyDashboard', () => {
  it('does not link a disabled button that has no tooltip', () => {
    const button = renderEmptyDashboard({ buttonDisabled: true });

    expect(button).toBeDisabled();
    expect(button.closest('a')).toBeNull();
  });

  it('does not link a disabled button and shows its tooltip on hover', async () => {
    const button = renderEmptyDashboard({
      buttonDisabled: true,
      disabledTooltipTitle: 'Ask an admin.',
    });

    expect(button).toBeDisabled();
    expect(button.closest('a')).toBeNull();
    fireEvent.mouseEnter(button.parentElement!);
    expect(await screen.findByText('Ask an admin.')).toBeInTheDocument();
  });

  it('links an enabled button', () => {
    const button = renderEmptyDashboard({ buttonDisabled: false });

    expect(button).toBeEnabled();
    expect(button.closest('a')).toHaveAttribute('href', '/form');
  });
});
