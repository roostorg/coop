import { render } from '@testing-library/react';
import { expect, it } from 'vitest';

import ReportReasonText from './ReportReasonText';

it('keeps the line breaks in a multi-line reason', () => {
  const reason = 'First detail\nSecond detail\nThird detail';
  const { container } = render(<ReportReasonText reason={reason} />);
  const text = container.firstElementChild as HTMLElement;
  expect(text.textContent).toBe(reason);
  expect(text).toHaveClass('whitespace-pre-line');
});
