/**
 * Views that go on while the person is somewhere else. A tool page holds the
 * filled-in form, a run with its uploads, a folder batch and the result, and
 * none of it may end because the person looks at another view.
 *
 * Such a view is mounted here, above the router, in a DOM element of its own,
 * and stays mounted until the person signs out. `KeptView` puts the element
 * where the view stands in the page and takes it out when the person leaves;
 * the view itself does not notice.
 *
 * A list needs less: `useKeptState` keeps its search or filter for the next
 * visit, equally until the person signs out.
 */
import { CatchBoundary } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { ErrorState } from "@/components/ErrorState";

interface KeptViews {
  /** The element a view lives in, made when it is first asked for. */
  elementOf(id: string): HTMLElement;
  /** What the view shows from now on. */
  show(id: string, content: ReactNode): void;
  /** What `useKeptState` keeps, by id. */
  values: Map<string, unknown>;
}

const KeptViewsContext = createContext<KeptViews | null>(null);

export function KeptViewsProvider({ children }: { children: ReactNode }) {
  const elements = useRef(new Map<string, HTMLElement>());
  const [contents, setContents] = useState<ReadonlyMap<string, ReactNode>>(new Map());
  const views = useMemo<KeptViews>(
    () => ({
      elementOf: (id) => {
        const element = elements.current.get(id) ?? document.createElement("div");
        elements.current.set(id, element);
        return element;
      },
      show: (id, content) => setContents((all) => new Map(all).set(id, content)),
      values: new Map(),
    }),
    [],
  );

  return (
    <KeptViewsContext.Provider value={views}>
      {children}
      {[...contents].map(([id, content]) =>
        createPortal(
          // The router catches a view that fails to render; these are outside of its routes.
          <CatchBoundary
            getResetKey={() => id}
            errorComponent={({ error, reset }) => <ErrorState error={error} onRetry={reset} />}
          >
            {content}
          </CatchBoundary>,
          views.elementOf(id),
          id,
        ),
      )}
    </KeptViewsContext.Provider>
  );
}

/** A view whose state is kept under `id` while the person is in other views. */
export function KeptView({ id, children }: { id: string; children: ReactNode }) {
  const views = useContext(KeptViewsContext);
  if (views === null) throw new Error("KeptView outside KeptViewsProvider");
  const place = useRef<HTMLDivElement>(null);
  // Layout effects: the content stands in its place before anything is painted.
  useLayoutEffect(() => {
    const element = views.elementOf(id);
    place.current?.append(element);
    return () => element.remove();
  }, [views, id]);
  useLayoutEffect(() => views.show(id, children), [views, id, children]);
  return <div ref={place} />;
}

/** `useState` whose value is found again under `id` when the view is next opened. */
export function useKeptState<T>(id: string, initial: T): [T, (next: T) => void] {
  const views = useContext(KeptViewsContext);
  if (views === null) throw new Error("useKeptState outside KeptViewsProvider");
  const { values } = views;
  const [value, setValue] = useState(() => (values.has(id) ? (values.get(id) as T) : initial));
  const keep = useCallback(
    (next: T) => {
      values.set(id, next);
      setValue(next);
    },
    [values, id],
  );
  return [value, keep];
}
