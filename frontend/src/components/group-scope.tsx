/**
 * Puts a crop group's crop dropdown into the page's toolbar without every page
 * knowing about groups.
 *
 * App wraps each page of a group route in a `GroupScopeProvider` holding the
 * picker. `PageToolbar` (and so `PageHeader`, `MapHeader`, `RangeHeader`) asks for
 * it with `useGroupScopeSlot`: the first toolbar the page mounts draws the picker,
 * any later one draws nothing, so a page with two toolbars shows it once. A page
 * with no shared toolbar at all gets it as a small floating pill instead, so the
 * crop can always be changed.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type ReactNode,
} from "react";

interface Slot {
  node: ReactNode;
  owner: string | null;
  claim: (id: string) => void;
  release: (id: string) => void;
}

const GroupScopeContext = createContext<Slot | null>(null);

export function GroupScopeProvider({ node, children }: { node: ReactNode; children: ReactNode }) {
  const [owners, setOwners] = useState<string[]>([]);
  // A toolbar mounts with its page (a lazy chunk may still be loading): give the page
  // a moment before deciding it has none, so the floating pill does not flash.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setSettled(true), 800);
    return () => window.clearTimeout(t);
  }, []);
  // Stable, so a toolbar's claim effect runs once per mount, not on every change.
  const claim = useCallback((id: string) => setOwners((o) => (o.includes(id) ? o : [...o, id])), []);
  const release = useCallback((id: string) => setOwners((o) => o.filter((x) => x !== id)), []);
  const value = useMemo<Slot>(
    () => ({ node, owner: owners[0] ?? null, claim, release }),
    [node, owners, claim, release],
  );
  return (
    <GroupScopeContext.Provider value={value}>
      {children}
      {node && settled && owners.length === 0 ? (
        <div
          data-testid="group-scope-floating"
          className="pointer-events-auto fixed right-4 top-3 z-[var(--z-header)] rounded-[var(--sd-radius-pill)] bg-background/90 shadow-sm backdrop-blur"
        >
          {node}
        </div>
      ) : null}
    </GroupScopeContext.Provider>
  );
}

/** The crop dropdown, for the first toolbar of the page only; null outside a group. */
export function useGroupScopeSlot(): ReactNode {
  const slot = useContext(GroupScopeContext);
  const id = useId();
  const claim = slot?.claim;
  const release = slot?.release;
  useEffect(() => {
    if (!claim || !release) return;
    claim(id);
    return () => release(id);
  }, [claim, release, id]);
  if (!slot || slot.owner !== id) return null;
  return slot.node;
}
