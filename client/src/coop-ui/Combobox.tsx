import { cn } from '@/lib/utils';
import * as PopoverPrimitive from '@radix-ui/react-popover';
import {
  useCombobox,
  useMultipleSelection,
  type UseComboboxGetItemPropsReturnValue,
  type UseComboboxGetMenuPropsReturnValue,
} from 'downshift';
import { Check, ChevronsUpDown, X } from 'lucide-react';
import * as React from 'react';

export type ComboboxOption = {
  value: string;
  label: string;
  disabled?: boolean;
  /** Indentation level, for hierarchical options such as nested policies. */
  depth?: number;
  /** Screen reader name when `label` alone lacks context, e.g. "Parent › Child". */
  accessibleLabel?: string;
};

const comboboxSizes = {
  small: 'px-3 py-2',
  medium: 'px-4 py-3',
  large: 'px-4 py-5',
} as const;

type AccessibleNameProps =
  | { 'aria-label': string; 'aria-labelledby'?: never }
  | { 'aria-labelledby': string; 'aria-label'?: never };

type ComboboxBaseProps = AccessibleNameProps & {
  options: readonly ComboboxOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  id?: string;
  size?: keyof typeof comboboxSizes;
  emptyMessage?: string;
};

const toAccessibleName = (props: AccessibleNameProps) => ({
  'aria-label': props['aria-label'],
  'aria-labelledby': props['aria-labelledby'],
});

const itemToString = (item: ComboboxOption | null) => item?.label ?? '';
const itemToKey = (item: ComboboxOption | null) => item?.value;
const isItemDisabled = (item: ComboboxOption) => Boolean(item.disabled);

function filterOptions(options: readonly ComboboxOption[], query: string) {
  const normalizedQuery = query.trim().toLowerCase();
  return normalizedQuery
    ? options.filter((option) =>
        option.label.toLowerCase().includes(normalizedQuery),
      )
    : [...options];
}

const fieldClasses = cn(
  'flex w-full items-center gap-2 rounded-lg border border-gray-200 bg-white text-sm transition-colors',
  'hover:border-gray-300',
  'focus-within:z-10 focus-within:border-indigo-500 focus-within:shadow-focus-indigo',
);

const inputClasses =
  'min-w-[4rem] flex-1 bg-transparent font-medium outline-none placeholder:text-gray-400 disabled:cursor-not-allowed';

function ComboboxPopover({
  isOpen,
  anchor,
  menuProps,
  isEmpty,
  emptyMessage,
  children,
}: {
  isOpen: boolean;
  anchor: React.ReactNode;
  menuProps: UseComboboxGetMenuPropsReturnValue;
  isEmpty: boolean;
  emptyMessage: string;
  children: React.ReactNode;
}) {
  return (
    <PopoverPrimitive.Root open={isOpen}>
      <PopoverPrimitive.Anchor asChild>{anchor}</PopoverPrimitive.Anchor>
      <PopoverPrimitive.Portal>
        {/* Downshift owns focus, dismissal and the listbox semantics. */}
        <PopoverPrimitive.Content
          role="presentation"
          align="start"
          sideOffset={4}
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
          onEscapeKeyDown={(event) => event.preventDefault()}
          className="z-50 w-[var(--radix-popover-trigger-width)] min-w-[8rem] rounded-md border border-gray-200 bg-white text-gray-800 shadow-sm"
        >
          <ul
            {...menuProps}
            className="m-0 max-h-72 list-none overflow-y-auto p-1"
          >
            {children}
          </ul>
          {/* Mounted while open so screen readers pick up the message when it appears. */}
          <div
            role="status"
            aria-live="polite"
            className={isEmpty ? 'px-3 py-2 text-sm text-gray-500' : 'sr-only'}
          >
            {isEmpty ? emptyMessage : null}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}

function hasNextSibling(
  items: readonly ComboboxOption[],
  index: number,
): boolean {
  const depth = items[index].depth ?? 0;
  for (const item of items.slice(index + 1)) {
    const itemDepth = item.depth ?? 0;
    if (itemDepth <= depth) {
      return itemDepth === depth;
    }
  }
  return false;
}

function ComboboxItem({
  option,
  selected,
  highlighted,
  continuesBelow,
  itemProps,
}: {
  option: ComboboxOption;
  selected: boolean;
  highlighted: boolean;
  /** Whether a sibling at the same depth follows, so the tree line continues. */
  continuesBelow: boolean;
  itemProps: UseComboboxGetItemPropsReturnValue;
}) {
  const depth = option.depth ?? 0;
  return (
    <li
      {...itemProps}
      aria-label={option.accessibleLabel}
      className={cn(
        'relative flex cursor-pointer select-none items-center rounded-sm py-1.5 pl-2 pr-8 text-sm',
        highlighted && 'bg-gray-100 text-gray-900',
        option.disabled && 'pointer-events-none opacity-50',
      )}
    >
      {Array.from({ length: Math.max(depth - 1, 0) }, (_, level) => (
        <span key={level} aria-hidden className="w-5 shrink-0" />
      ))}
      {depth > 0 ? (
        <span aria-hidden className="relative w-5 shrink-0 self-stretch">
          <span
            className={cn(
              'absolute -top-1.5 left-1.5 border-l border-gray-300',
              continuesBelow ? '-bottom-1.5' : 'h-[calc(50%+0.375rem)]',
            )}
          />
          <span className="absolute left-1.5 top-1/2 w-2.5 border-t border-gray-300" />
        </span>
      ) : null}
      {option.label}
      {selected ? (
        <Check className="absolute right-2 h-4 w-4" aria-hidden />
      ) : null}
    </li>
  );
}

type ComboboxProps = ComboboxBaseProps & {
  value: string | null | undefined;
  onChange: (value: string | null) => void;
};

function Combobox({
  options,
  value,
  onChange,
  placeholder,
  disabled,
  className,
  id,
  size = 'medium',
  emptyMessage = 'No results',
  ...ariaProps
}: ComboboxProps) {
  const accessibleName = toAccessibleName(ariaProps);
  const selectedItem = options.find((option) => option.value === value) ?? null;
  const [query, setQuery] = React.useState('');
  const items =
    query === itemToString(selectedItem)
      ? [...options]
      : filterOptions(options, query);

  const {
    isOpen,
    highlightedIndex,
    getInputProps,
    getToggleButtonProps,
    getMenuProps,
    getItemProps,
  } = useCombobox<ComboboxOption>({
    items,
    selectedItem,
    itemToString,
    itemToKey,
    isItemDisabled,
    inputId: id,
    onInputValueChange: ({ inputValue }) => setQuery(inputValue),
    onSelectedItemChange: ({ selectedItem: item }) =>
      onChange(item?.value ?? null),
    stateReducer: (state, { type, changes }) => {
      switch (type) {
        case useCombobox.stateChangeTypes.InputKeyDownEscape:
          // Escape closes the menu but never clears the selection.
          return {
            ...changes,
            selectedItem: state.selectedItem,
            inputValue: itemToString(state.selectedItem),
          };
        case useCombobox.stateChangeTypes.InputBlur:
          return {
            ...changes,
            inputValue: itemToString(changes.selectedItem ?? null),
          };
        default:
          return changes;
      }
    },
  });

  return (
    <ComboboxPopover
      isOpen={isOpen}
      menuProps={getMenuProps(accessibleName, { suppressRefError: true })}
      isEmpty={items.length === 0}
      emptyMessage={emptyMessage}
      anchor={
        <div
          className={cn(
            fieldClasses,
            comboboxSizes[size],
            disabled && 'cursor-not-allowed opacity-50',
            className,
          )}
        >
          <input
            {...getInputProps({ disabled, placeholder, ...accessibleName })}
            className={inputClasses}
          />
          <button
            type="button"
            {...getToggleButtonProps({ disabled })}
            aria-label="Toggle options"
          >
            <ChevronsUpDown className="h-4 w-4 opacity-50" aria-hidden />
          </button>
        </div>
      }
    >
      {isOpen
        ? items.map((option, index) => (
            <ComboboxItem
              key={option.value}
              option={option}
              selected={option.value === value}
              highlighted={highlightedIndex === index}
              continuesBelow={hasNextSibling(items, index)}
              itemProps={getItemProps({ item: option, index })}
            />
          ))
        : null}
    </ComboboxPopover>
  );
}

type MultiComboboxProps = ComboboxBaseProps & {
  value: readonly string[];
  onChange: (value: string[]) => void;
};

function MultiCombobox({
  options,
  value,
  onChange,
  placeholder,
  disabled,
  className,
  id,
  size = 'medium',
  emptyMessage = 'No results',
  ...ariaProps
}: MultiComboboxProps) {
  const accessibleName = toAccessibleName(ariaProps);
  const [query, setQuery] = React.useState('');
  const selectedItems = value.map(
    (selectedValue) =>
      options.find((option) => option.value === selectedValue) ?? {
        value: selectedValue,
        label: selectedValue,
      },
  );
  const items = filterOptions(options, query);

  const { getSelectedItemProps, getDropdownProps, removeSelectedItem } =
    useMultipleSelection<ComboboxOption>({
      selectedItems,
      itemToKey,
      onSelectedItemsChange: ({ selectedItems: newItems }) =>
        onChange(newItems.map((item) => item.value)),
    });

  const toggleItem = (item: ComboboxOption) =>
    onChange(
      value.includes(item.value)
        ? value.filter((selectedValue) => selectedValue !== item.value)
        : [...value, item.value],
    );

  const {
    isOpen,
    highlightedIndex,
    getInputProps,
    getToggleButtonProps,
    getMenuProps,
    getItemProps,
  } = useCombobox<ComboboxOption>({
    items,
    itemToString,
    itemToKey,
    isItemDisabled,
    inputId: id,
    inputValue: query,
    selectedItem: null,
    stateReducer: (state, { type, changes }) => {
      switch (type) {
        case useCombobox.stateChangeTypes.InputKeyDownEnter:
        case useCombobox.stateChangeTypes.ItemClick:
          // Keep the menu open so several options can be picked in a row.
          // The query is cleared, so the full option list is shown again.
          return {
            ...changes,
            isOpen: true,
            highlightedIndex: changes.selectedItem
              ? options.findIndex(
                  (option) => option.value === changes.selectedItem?.value,
                )
              : state.highlightedIndex,
            inputValue: '',
          };
        case useCombobox.stateChangeTypes.InputKeyDownEscape:
        case useCombobox.stateChangeTypes.InputBlur:
          // Cancelling or tabbing away drops the search and must not pick the
          // highlighted option.
          return { ...changes, selectedItem: null, inputValue: '' };
        default:
          return changes;
      }
    },
    onStateChange: ({ type, inputValue, selectedItem }) => {
      switch (type) {
        case useCombobox.stateChangeTypes.InputKeyDownEnter:
        case useCombobox.stateChangeTypes.ItemClick:
          if (selectedItem) {
            toggleItem(selectedItem);
          }
          setQuery('');
          break;
        case useCombobox.stateChangeTypes.InputChange:
          setQuery(inputValue ?? '');
          break;
        case useCombobox.stateChangeTypes.InputKeyDownEscape:
        case useCombobox.stateChangeTypes.InputBlur:
          setQuery('');
          break;
        default:
          break;
      }
    },
  });

  return (
    <ComboboxPopover
      isOpen={isOpen}
      menuProps={getMenuProps(
        { ...accessibleName, 'aria-multiselectable': true },
        { suppressRefError: true },
      )}
      isEmpty={items.length === 0}
      emptyMessage={emptyMessage}
      anchor={
        <div
          className={cn(
            fieldClasses,
            comboboxSizes[size],
            disabled && 'cursor-not-allowed opacity-50',
            className,
          )}
        >
          {/* Capped so many selections scroll instead of growing the field. */}
          <div className="flex max-h-16 min-w-0 flex-1 flex-wrap items-center gap-1 overflow-y-auto">
            {selectedItems.map((item, index) => (
              <span
                key={item.value}
                {...getSelectedItemProps({ selectedItem: item, index })}
                className="inline-flex items-center gap-1 rounded-md bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {item.label}
                <button
                  type="button"
                  disabled={disabled}
                  aria-label={`Remove ${item.label}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    removeSelectedItem(item);
                  }}
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              </span>
            ))}
            <input
              {...getInputProps(
                getDropdownProps({
                  preventKeyAction: isOpen,
                  disabled,
                  placeholder: selectedItems.length ? undefined : placeholder,
                  ...accessibleName,
                }),
              )}
              className={inputClasses}
            />
          </div>
          <button
            type="button"
            {...getToggleButtonProps({ disabled })}
            aria-label="Toggle options"
          >
            <ChevronsUpDown className="h-4 w-4 opacity-50" aria-hidden />
          </button>
        </div>
      }
    >
      {isOpen
        ? items.map((option, index) => (
            <ComboboxItem
              key={option.value}
              option={option}
              selected={value.includes(option.value)}
              highlighted={highlightedIndex === index}
              continuesBelow={hasNextSibling(items, index)}
              itemProps={getItemProps({
                item: option,
                index,
                // In a multi-select listbox, aria-selected means chosen, not highlighted.
                'aria-selected': value.includes(option.value),
              })}
            />
          ))
        : null}
    </ComboboxPopover>
  );
}

export { Combobox, MultiCombobox };
