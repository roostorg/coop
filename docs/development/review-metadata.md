# Review metadata panels

A deployment can wrap the review tree in `ReviewMetadataContext.Provider` from `client/src/webpages/dashboard/mrt/manual_review_job/v2/ReviewMetadata.tsx`. The provider value is a React component, not a rendered element. Without a provider, the field list renders normally.

```tsx
function Activity({ values }: ReviewMetadataProps) {
  const visits = values.get('visits');
  return typeof visits === 'number' ? <span>{visits} visits</span> : null;
}

<ReviewMetadataContext.Provider value={Activity}>
  {children}
</ReviewMetadataContext.Provider>;
```

The panel receives the primary content or user item's `itemId`, `itemTypeId`, and a read-only map of visible boolean and finite numeric fields. Missing values are distinct from zero and false. The map excludes text, media, containers and hidden fields. No panel mounts if visibility settings are unavailable or no visible value is present.

The extension adds no requests or permissions. Keep deployment rules in the provider, return `null` for unsupported items, and do not use an item identifier as proof of authorization. Panel rendering errors do not replace the review controls.
