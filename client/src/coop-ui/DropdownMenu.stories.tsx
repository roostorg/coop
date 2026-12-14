import { Button } from '@/coop-ui/Button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/coop-ui/DropdownMenu';
import { Meta, StoryObj } from '@storybook/react';
import React from 'react';

const meta: Meta<typeof DropdownMenu> = {
  title: 'Components/DropdownMenu',
  component: DropdownMenu,
};

export default meta;

type Story = StoryObj<typeof DropdownMenu>;

export const Basic: Story = {
  render: () => (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline">Move to queue</Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem>Default</DropdownMenuItem>
        <DropdownMenuItem disabled>Escalations</DropdownMenuItem>
        <DropdownMenuItem>Regional</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  ),
};
