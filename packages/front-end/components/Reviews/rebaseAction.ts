import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

// Bringing a draft up to date with live, offered by the publish panel that owns
// the merge so a notice elsewhere on the page can run the same action.
export type RebaseAction = {
  conflict: boolean;
  loading: boolean;
  run: () => void;
};

type Offer = (id: symbol, action: RebaseAction | null) => void;

export const RebaseActionSlot = createContext<Offer | null>(null);

// The first action still on offer; a copy in a popover can come and go.
export function useRebaseActionHost(): [RebaseAction | null, Offer] {
  const [offers, setOffers] = useState<{ id: symbol; action: RebaseAction }[]>(
    [],
  );
  const offer = useCallback<Offer>((id, action) => {
    setOffers((cur) => [
      ...cur.filter((o) => o.id !== id),
      ...(action ? [{ id, action }] : []),
    ]);
  }, []);
  return [offers[0]?.action ?? null, offer];
}

export function useOfferRebase(action: RebaseAction | null) {
  const offer = useContext(RebaseActionSlot);
  const [id] = useState(() => Symbol("rebase"));
  const run = useRef(action?.run);
  useEffect(() => {
    run.current = action?.run;
  });
  const offered = action !== null;
  const conflict = action?.conflict ?? false;
  const loading = action?.loading ?? false;
  useEffect(() => {
    if (!offer) return;
    offer(
      id,
      offered ? { conflict, loading, run: () => run.current?.() } : null,
    );
    return () => offer(id, null);
  }, [offer, id, offered, conflict, loading]);
}
