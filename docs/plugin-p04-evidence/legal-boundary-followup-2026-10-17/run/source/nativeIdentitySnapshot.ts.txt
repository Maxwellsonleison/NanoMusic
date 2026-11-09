// QA baselines must not keep retired canvases, media or entire renderers alive.
// The supplied ID registry uses WeakMap keys and never reuses an ID.
export function nativeIdentitySnapshot<T extends object>(
  identity: { root: T | null; nodes: T[]; main: T | null | undefined },
  id: (value: T) => number,
) {
  return {
    root: identity.root ? id(identity.root) : null,
    ids: identity.nodes.map(id),
    main: identity.main ? id(identity.main) : null,
  };
}
