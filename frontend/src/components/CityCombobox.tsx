'use client';

import { forwardRef, useEffect, useId, useMemo, useRef, useState } from 'react';

/** « casa  maârif » → « casa maarif » : compare city names as people type them. */
export const norm = (v: string) =>
  v.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

type Props = {
  cities: string[];
  value: string;
  onChange: (v: string) => void;
  /** Called when the field loses focus (snap to the exact spelling). */
  onCommit: () => void;
  placeholder: string;
  noMatch: string;
  invalid: boolean;
  describedBy: string;
};

/**
 * City picker drawn by the site instead of the browser's <datalist> popup,
 * which is dark and oversized on desktop Chrome and missing on many phones.
 * ARIA combobox: type to filter, arrows + Enter, Esc closes, tap to pick.
 */
const CityCombobox = forwardRef<HTMLInputElement, Props>(function CityCombobox(
  { cities, value, onChange, onCommit, placeholder, noMatch, invalid, describedBy },
  ref,
) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const listRef = useRef<HTMLUListElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  // Starts-with first, then word-starts (« maarif » finds « Casablanca - Maarif »), then anywhere.
  const matches = useMemo(() => {
    const q = norm(value);
    if (!q) return cities;
    const a: string[] = [], b: string[] = [], c: string[] = [];
    for (const city of cities) {
      const n = norm(city);
      if (n.startsWith(q)) a.push(city);
      else if (n.includes(' ' + q)) b.push(city);
      else if (n.includes(q)) c.push(city);
    }
    return [...a, ...b, ...c];
  }, [cities, value]);

  useEffect(() => setActive(-1), [value]);

  // Keep the highlighted row visible while arrowing through the list.
  useEffect(() => {
    if (active < 0) return;
    listRef.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  // Close when tapping elsewhere (touch devices don't always blur the input).
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);

  const pick = (city: string) => {
    onChange(city);
    setOpen(false);
  };

  const q = norm(value);
  const highlight = (city: string) => {
    if (!q) return city;
    // Bold the typed part, mapped back onto the accented original.
    const plain = city.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
    const words = q.split(' ');
    const i = plain.indexOf(words[0]);
    if (i < 0) return city;
    const end = i + words[0].length;
    return (
      <>
        {city.slice(0, i)}
        <mark>{city.slice(i, end)}</mark>
        {city.slice(end)}
      </>
    );
  };

  return (
    <div className={`combo${open ? ' combo--open' : ''}`} ref={wrapRef}>
      <input
        ref={ref}
        // Neutral id/name + an autocomplete token browsers don't know: Chrome
        // ignores "off" on fields it guesses are addresses (from "city") and
        // would open its own suggestion list on top of ours.
        id="dest-pick"
        name="dest-pick"
        required
        maxLength={50}
        autoComplete="md-destination"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 ? `${listId}-${active}` : undefined}
        aria-describedby={describedBy}
        // Red only once they leave the field, not while they type.
        aria-invalid={(invalid && !open) || undefined}
        placeholder={placeholder}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onFocus={(e) => {
          setOpen(true);
          // Phones: lift the field to the top so the keyboard leaves room for the list.
          if (window.matchMedia('(max-width: 640px)').matches) {
            const el = e.currentTarget;
            setTimeout(() => el.scrollIntoView({ block: 'start', behavior: 'smooth' }), 300);
          }
        }}
        onBlur={() => {
          setOpen(false);
          onCommit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(i + 1, matches.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === 'Enter' && open && matches.length) {
            // Enter picks the highlighted row, or the only/best match.
            e.preventDefault();
            pick(matches[active >= 0 ? active : 0]);
          } else if (e.key === 'Escape') {
            setOpen(false);
          }
        }}
      />
      <svg className="combo__chevron" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" strokeWidth="1.6" />
      </svg>
      {open && cities.length > 0 && (
        <ul className="combo__list" id={listId} role="listbox" ref={listRef}>
          {matches.length ? (
            matches.map((city, i) => (
              <li
                key={city}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === active}
                className={`combo__opt${i === active ? ' is-active' : ''}${city === value ? ' is-picked' : ''}`}
                // mousedown, not click: fires before the input's blur closes the list.
                onMouseDown={(e) => {
                  e.preventDefault();
                  pick(city);
                }}
                onMouseMove={() => setActive(i)}
              >
                {highlight(city)}
              </li>
            ))
          ) : (
            <li className="combo__empty" role="presentation">{noMatch}</li>
          )}
        </ul>
      )}
    </div>
  );
});

export default CityCombobox;
