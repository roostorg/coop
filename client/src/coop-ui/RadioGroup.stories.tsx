import { Label } from '@/coop-ui/Label';
import { RadioGroup, RadioGroupItem } from '@/coop-ui/RadioGroup';
import { Meta, StoryObj } from '@storybook/react';
import React from 'react';

const meta: Meta<typeof RadioGroup> = {
  title: 'Components/RadioGroup',
  component: RadioGroup,
};

export default meta;

type Story = StoryObj<typeof RadioGroup>;

export const Basic: Story = {
  render: () => (
    <RadioGroup defaultValue="draft" aria-label="Rule status">
      {[
        { value: 'draft', label: 'Draft' },
        { value: 'background', label: 'Background' },
        { value: 'live', label: 'Live' },
        { value: 'archived', label: 'Archived', disabled: true },
      ].map(({ value, label, disabled }) => (
        <div key={value} className="flex items-center gap-2">
          <RadioGroupItem id={value} value={value} disabled={disabled} />
          <Label htmlFor={value}>{label}</Label>
        </div>
      ))}
    </RadioGroup>
  ),
};
