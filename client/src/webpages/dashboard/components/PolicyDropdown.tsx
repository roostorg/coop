import {
  Combobox,
  MultiCombobox,
  type ComboboxOption,
} from '@/coop-ui/Combobox';
import sortBy from 'lodash/sortBy';
import { useMemo } from 'react';

import { TreeNode as CustomTreeNode, treeFromList } from '../../../utils/tree';
import { If } from '../../../utils/typescript-types';

type Policy = {
  readonly id?: string | undefined;
  readonly name: string;
  readonly parentId?: string | null | undefined;
};

function policyOptions(
  nodes: readonly CustomTreeNode<Policy>[],
  ancestors: readonly string[] = [],
): ComboboxOption[] {
  return sortBy(nodes, (node) => node.value.name).flatMap((node) => {
    const path = [...ancestors, node.key];
    return [
      {
        value: node.value.id!,
        label: node.key,
        depth: ancestors.length,
        accessibleLabel: ancestors.length ? path.join(' › ') : undefined,
      },
      ...policyOptions(node.children, path),
    ];
  });
}

export default function PolicyDropdown<SelectMultiple extends boolean>(props: {
  policies: readonly Policy[];
  onChange: (values: If<SelectMultiple, readonly string[], string>) => void;
  selectedPolicyIds: If<SelectMultiple, readonly string[], string> | undefined;
  placeholder?: string | undefined;
  multiple: SelectMultiple;
  className?: string;
  disabled?: boolean;
}) {
  const {
    policies,
    onChange,
    selectedPolicyIds,
    placeholder,
    multiple,
    className,
    disabled,
  } = props;

  const options = useMemo(
    () =>
      policyOptions(
        treeFromList<Policy>(
          sortBy(policies, (policy) => policy.name) ?? [],
          { name: 'root' },
          (policy) => ({
            id: policy.id,
            name: policy.name,
          }),
        ).root.children,
      ),
    [policies],
  );

  if (multiple) {
    return (
      <MultiCombobox
        aria-label="Policies"
        size="small"
        className={className}
        options={options}
        value={(selectedPolicyIds as readonly string[] | undefined) ?? []}
        onChange={(values) =>
          onChange(
            values as readonly string[] as If<
              SelectMultiple,
              readonly string[],
              string
            >,
          )
        }
        placeholder={placeholder ?? 'Select policies'}
        disabled={disabled}
      />
    );
  }

  const selectedPolicyId: string | undefined = Array.isArray(selectedPolicyIds)
    ? selectedPolicyIds[0]
    : (selectedPolicyIds as string | undefined);

  return (
    <Combobox
      aria-label="Policy"
      size="small"
      className={className}
      options={options}
      value={selectedPolicyId}
      onChange={(value) => {
        if (value != null) {
          onChange(value as If<SelectMultiple, readonly string[], string>);
        }
      }}
      placeholder={placeholder ?? 'Select policy'}
      disabled={disabled}
    />
  );
}
