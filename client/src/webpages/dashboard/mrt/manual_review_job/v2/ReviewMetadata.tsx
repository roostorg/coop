import type { ItemTypeFieldFieldData } from '@/webpages/dashboard/item_types/itemTypeUtils';
import {
  Component,
  createContext,
  useContext,
  type ComponentType,
  type ReactNode,
} from 'react';

export type ReviewMetadataProps = {
  itemId: string;
  itemTypeId: string;
  values: ReadonlyMap<string, number | boolean>;
};

// A deployment may provide its own panel around the review tree. There is
// deliberately no global registry, default panel or raw item payload.
export const ReviewMetadataContext =
  createContext<ComponentType<ReviewMetadataProps> | null>(null);

class PanelBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render(): ReactNode {
    return this.state.failed ? null : this.props.children;
  }
}

export function ReviewMetadata({
  itemId,
  itemTypeId,
  fields,
}: {
  itemId: string;
  itemTypeId: string;
  fields: readonly ItemTypeFieldFieldData[];
}) {
  const Panel = useContext(ReviewMetadataContext);
  if (!Panel || !fields.some((field) => field.value != null)) return null;
  const values = new Map<string, number | boolean>();
  for (const field of fields) {
    if (
      (field.type === 'BOOLEAN' && typeof field.value === 'boolean') ||
      (field.type === 'NUMBER' &&
        typeof field.value === 'number' &&
        Number.isFinite(field.value))
    ) {
      values.set(field.name, field.value);
    }
  }
  return (
    <PanelBoundary key={JSON.stringify([itemTypeId, itemId])}>
      <Panel itemId={itemId} itemTypeId={itemTypeId} values={values} />
    </PanelBoundary>
  );
}
