'use client';

/**
 * Le choix d'un autre produit, dans « Modifier ma commande » : recherche par
 * nom ou référence, famille, et une grille de photos. Un clic remplace
 * l'article ; format et cadre se règlent ensuite comme d'habitude.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Locale } from '@/i18n/config';
import type { Category, Product } from '@/types';
import { getDict } from '@/i18n/dictionaries';
import { formatPrice } from '@/lib/format';
import { priceRange } from '@/lib/options';
import { norm } from './CityCombobox';
import ProductImage from './ProductImage';

const PAGE = 12;

const T = {
  fr: {
    title: 'Choisissez le nouveau produit',
    search: 'Rechercher un nom ou une référence',
    family: 'Famille',
    all: 'Toutes les familles',
    none: 'Aucun produit trouvé. Essayez un autre mot ou une autre famille.',
    more: 'Voir plus',
    cancel: 'Garder mon produit',
  },
  en: {
    title: 'Choose the new product',
    search: 'Search a name or reference',
    family: 'Category',
    all: 'All categories',
    none: 'No product found. Try another word or another category.',
    more: 'Show more',
    cancel: 'Keep my product',
  },
};

export default function ProductSwap({
  products,
  categories,
  current,
  locale,
  scope,
  onPick,
  onClose,
}: {
  products: Product[];
  categories: Category[];
  /** L'article à remplacer ; absent s'il n'est plus au catalogue. */
  current?: Product;
  locale: Locale;
  /** Préfixe des id : plusieurs articles sur la même page. */
  scope: string;
  onPick: (p: Product) => void;
  onClose: () => void;
}) {
  const t = T[locale];
  const dict = getDict(locale);
  const [search, setSearch] = useState('');
  const [family, setFamily] = useState(current?.categoryId || '');
  const [shown, setShown] = useState(PAGE);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    box.current?.focus({ preventScroll: true });
    box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, []);

  const found = useMemo(() => {
    const words = norm(search).split(' ').filter(Boolean);
    return products.filter((p) => {
      if (p.id === current?.id || p.inStock === false) return false;
      if (family && p.categoryId !== family) return false;
      const text = norm(`${p.id} ${p.name[locale]} ${p.colors.map((c) => c[locale]).join(' ')}`);
      return words.every((w) => text.includes(w));
    });
  }, [products, current?.id, family, search, locale]);

  return (
    <div className="swap" ref={box} tabIndex={-1} role="group" aria-label={t.title}>
      <div className="swap__top">
        <strong>{t.title}</strong>
        <button type="button" className="btn btn--outline btn--sm" onClick={onClose}>{t.cancel}</button>
      </div>
      <div className="field--row">
        <div className="field">
          <label htmlFor={`${scope}swap-q`}>{t.search}</label>
          <input
            id={`${scope}swap-q`}
            type="search"
            autoComplete="off"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setShown(PAGE);
            }}
            // Entrée chercherait à enregistrer toute la commande.
            onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
          />
        </div>
        <div className="field">
          <label htmlFor={`${scope}swap-f`}>{t.family}</label>
          <select
            id={`${scope}swap-f`}
            value={family}
            onChange={(e) => {
              setFamily(e.target.value);
              setShown(PAGE);
            }}
          >
            <option value="">{t.all}</option>
            {categories.map((c) => (
              <option key={c.id} value={c.id}>{c.name[locale]}</option>
            ))}
          </select>
        </div>
      </div>

      {found.length ? (
        <div className="swap__grid">
          {found.slice(0, shown).map((p) => {
            const { low, high } = priceRange(p);
            return (
              <button key={p.id} type="button" className="swap__item" onClick={() => onPick(p)}>
                <ProductImage src={p.images[0]} alt="" seed={p.slug} sizes="180px" />
                <span className="swap__name">{p.name[locale]}</span>
                <span className="small muted">
                  {low > 0
                    ? `${high > low ? `${dict.common.from} ` : ''}${formatPrice(low, locale)}`
                    : dict.common.onRequest}
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <p className="muted" role="status">{t.none}</p>
      )}
      {found.length > shown && (
        <button type="button" className="btn btn--outline btn--sm" onClick={() => setShown((n) => n + PAGE)}>
          {t.more} ({found.length - shown})
        </button>
      )}
    </div>
  );
}
