import {
  Combobox,
  MultiCombobox,
  type ComboboxOption,
} from '@/coop-ui/Combobox';
import { Label } from '@/coop-ui/Label';
import { Meta, StoryObj } from '@storybook/react';
import React, { useState } from 'react';

const meta: Meta<typeof Combobox> = {
  title: 'Components/Combobox',
  component: Combobox,
};

export default meta;

type Story = StoryObj<typeof Combobox>;

const fruits: ComboboxOption[] = [
  { value: 'apple', label: 'Apple' },
  { value: 'banana', label: 'Banana' },
  { value: 'blueberry', label: 'Blueberry' },
  { value: 'grapes', label: 'Grapes', disabled: true },
  { value: 'pineapple', label: 'Pineapple' },
];

const policies: ComboboxOption[] = [
  { value: 'hate', label: 'Hate speech' },
  {
    value: 'slurs',
    label: 'Slurs',
    depth: 1,
    accessibleLabel: 'Hate speech › Slurs',
  },
  {
    value: 'dehumanization',
    label: 'Dehumanization',
    depth: 1,
    accessibleLabel: 'Hate speech › Dehumanization',
  },
  {
    value: 'animal-comparisons',
    label: 'Animal comparisons',
    depth: 2,
    accessibleLabel: 'Hate speech › Dehumanization › Animal comparisons',
  },
  { value: 'spam', label: 'Spam' },
];

export const Single: Story = {
  render: function Render() {
    const [value, setValue] = useState<string | null>(null);
    return (
      <div className="w-72 space-y-2">
        <Label id="fruit-label" htmlFor="fruit">
          Fruit
        </Label>
        <Combobox
          id="fruit"
          aria-labelledby="fruit-label"
          options={fruits}
          value={value}
          onChange={setValue}
          placeholder="Search fruits"
        />
      </div>
    );
  },
};

export const Multiple: Story = {
  render: function Render() {
    const [value, setValue] = useState<string[]>(['banana']);
    return (
      <div className="w-72">
        <MultiCombobox
          aria-label="Fruits"
          options={fruits}
          value={value}
          onChange={setValue}
          placeholder="Search fruits"
        />
      </div>
    );
  },
};

export const Hierarchical: Story = {
  render: function Render() {
    const [value, setValue] = useState<string[]>([]);
    return (
      <div className="w-72">
        <MultiCombobox
          aria-label="Policies"
          options={policies}
          value={value}
          onChange={setValue}
          placeholder="Select policies"
        />
      </div>
    );
  },
};

export const Disabled: Story = {
  render: () => (
    <div className="w-72">
      <Combobox
        aria-label="Fruit"
        options={fruits}
        value="apple"
        onChange={() => {}}
        disabled
      />
    </div>
  ),
};
