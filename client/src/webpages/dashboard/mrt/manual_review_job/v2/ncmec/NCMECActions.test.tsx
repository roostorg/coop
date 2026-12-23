import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import NCMECActions from './NCMECActions';

vi.mock('@/graphql/generated', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/graphql/generated')>()),
  useGQLAllManualReviewQueuesQuery: () => ({ loading: false }),
  useGQLPermissionsQuery: () => ({
    loading: false,
    data: { me: { permissions: [] } },
  }),
}));

afterEach(cleanup);

function renderActions(
  props: { returnJob?: () => Promise<void>; busy?: boolean } = {},
) {
  const setReturnModalVisible = vi.fn();
  const actions = (returnModalVisible: boolean) => (
    <NCMECActions
      setSendReportModalVisible={vi.fn()}
      setDeselectAndIgnoreModalVisible={vi.fn()}
      isAnyMediaSelected={false}
      canSendReport
      sendDisabledReason=""
      submitDecision={vi.fn()}
      moveToQueueMenuVisible={false}
      setMoveToQueueMenuVisible={vi.fn()}
      skipToNextJob={vi.fn()}
      returnJob={props.returnJob}
      busy={props.busy ?? false}
      returnModalVisible={returnModalVisible}
      setReturnModalVisible={setReturnModalVisible}
      disableKeyboardShortcuts={false}
    />
  );
  const { rerender } = render(actions(false));
  return {
    setReturnModalVisible,
    openModal: () => rerender(actions(true)),
  };
}

it('asks for confirmation before returning the job', async () => {
  const returnJob = vi.fn(async () => {});
  const { setReturnModalVisible, openModal } = renderActions({ returnJob });

  fireEvent.click(screen.getByText('Return Job'));
  expect(setReturnModalVisible).toHaveBeenCalledWith(true);
  expect(returnJob).not.toHaveBeenCalled();

  openModal();
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Return' }));
  });
  expect(returnJob).toHaveBeenCalledOnce();
  expect(setReturnModalVisible).toHaveBeenLastCalledWith(false);
});

it('keeps the confirmation open while a request is in flight', () => {
  const { setReturnModalVisible, openModal } = renderActions({
    returnJob: vi.fn(async () => {}),
    busy: true,
  });
  openModal();

  expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  expect(screen.getByRole('button', { name: /Return$/ })).toBeDisabled();
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape', keyCode: 27 });
  expect(setReturnModalVisible).not.toHaveBeenCalled();
});

it('omits Return Job when the reviewer may not return the job', () => {
  renderActions();
  expect(screen.getByText('Skip')).toBeInTheDocument();
  expect(screen.queryByText('Return Job')).toBeNull();
});
