import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { composing } from "../keys";
import { remember, restore, type Origin } from "../focus";
import { useApp, useAppStore } from "../context";
import { panels } from "../panels";
import { revealHit, searchProject, type Hit } from "./find";

/** The left sidebar view that searches the open project as the user types. */
export function SearchView() {
  const store = useAppStore();
  const blueprint = useApp((s) => s.project?.blueprint);
  const query = useApp((s) => s.searchQuery);
  const focus = useApp((s) => s.searchFocus);
  const [chosen, setChosen] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  // Where the focus was before Search took it. Escape gives it back.
  const before = useRef<Origin | null>(null);

  useEffect(() => {
    if (document.activeElement !== input.current) before.current = remember();
    input.current?.focus();
    input.current?.select();
  }, [focus]);

  const groups = useMemo(
    () => (blueprint ? searchProject(blueprint, query) : []),
    [blueprint, query],
  );
  const hits = groups.flatMap((g) => g.hits);
  const at = Math.min(chosen, Math.max(0, hits.length - 1));
  const total = groups.reduce((sum, g) => sum + g.total, 0);
  const wanted = query.trim();

  const reveal = (hit: Hit | undefined) => hit && revealHit(store, hit, panels);

  function key(e: KeyboardEvent<HTMLInputElement>) {
    if (composing({ isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode })) return;
    if (e.key === "Escape" && before.current) {
      e.preventDefault();
      restore(before.current);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const step = e.key === "ArrowDown" ? 1 : -1;
      setChosen((at + step + hits.length) % Math.max(1, hits.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      reveal(hits[at]);
    }
  }

  let row = -1;
  return (
    <div className="search" role="search" aria-label="Search the project">
      <div className="search-box">
        <input
          ref={input}
          type="search"
          aria-label="Search the project"
          placeholder="Search nodes, records, cases, items"
          value={query}
          disabled={!blueprint}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => {
            store.getState().setSearchQuery(e.target.value);
            setChosen(0);
          }}
          onKeyDown={key}
        />
      </div>
      <div className="search-results" role="status" aria-live="polite">
        {!blueprint && <p className="muted side-note">Open a project to search it.</p>}
        {blueprint && !wanted && (
          <p className="muted side-note">Type to search the nodes, records, cases and items.</p>
        )}
        {blueprint && wanted && !groups.length && (
          <p className="muted side-note">No matches for “{wanted}”.</p>
        )}
        {groups.length > 0 && (
          <p className="visually-hidden">
            {total} {total === 1 ? "match" : "matches"} in {groups.length}{" "}
            {groups.length === 1 ? "group" : "groups"}.
          </p>
        )}
      </div>
      {groups.map((group) => (
        <section className="side-section" key={group.kind} aria-label={group.title}>
          <h2>
            <span className="clip">{group.title}</span>
            <span className="count">{group.total}</span>
          </h2>
          <ul className="side-list">
            {group.hits.map((hit) => {
              row += 1;
              const mine = row;
              return (
                <li key={hit.kind + ":" + hit.id}>
                  <button
                    type="button"
                    className="search-row"
                    aria-current={mine === at ? "true" : undefined}
                    title={`${hit.label}. ${hit.field}: ${hit.before}${hit.match}${hit.after}`}
                    onClick={() => {
                      setChosen(mine);
                      reveal(hit);
                    }}
                  >
                    <span className="clip">{hit.label}</span>
                    <span className="clip muted found">
                      {hit.field}: {hit.before}
                      <mark>{hit.match}</mark>
                      {hit.after}
                    </span>
                  </button>
                </li>
              );
            })}
            {group.total > group.hits.length && (
              <li className="muted side-note">
                {group.total - group.hits.length} more. Narrow the search.
              </li>
            )}
          </ul>
        </section>
      ))}
    </div>
  );
}
