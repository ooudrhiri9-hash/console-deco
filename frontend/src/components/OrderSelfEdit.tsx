'use client';

/**
 * « Modifier ma commande » : la page du lien personnel envoyé au client
 * (/modifier-ma-commande/?ref=CMD-…&cle=…).
 *
 * Le client change format, encadrement, couleur du cadre, quantités, remplace
 * un article par un autre produit (ProductSwap), en retire un et corrige ses coordonnées. Le serveur recalcule tout
 * (PUT /api/orders/:ref/edit) et repasse la commande « nouvelle » : l'atelier
 * reconfirme le nouveau total avant l'expédition. Dès qu'un colis Forcelog
 * existe, la page montre la commande sans la modifier (OrderSummary) et
 * propose WhatsApp.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Locale } from '@/i18n/config';
import type { OptionChoice, Product } from '@/types';
import { apiUrl } from '@/config/api';
import { dimensionsLabel, formatPrice } from '@/lib/format';
import { waLink } from '@/lib/whatsapp';
import {
  CUSTOM_SIZE,
  frameOption,
  optionApplies,
  optionsOf,
  packCustomSize,
  parseCustomSize,
  pickedValue,
  resolveChoice,
  sizeOption,
  unitPrice,
} from '@/lib/options';
import { useLiveCatalogue } from './LiveCatalogue';
import { CustomSizeFields, CustomSizeTile, emptyDims, type Dims } from './CustomSize';
import { getDict } from '@/i18n/dictionaries';
import OptionPicker, { FramePicker, SizePicker } from './OptionPicker';
import ProductSwap from './ProductSwap';
import CityCombobox, { norm } from './CityCombobox';
import { useCities } from './CheckoutForm';
import { MinusIcon, PlusIcon, WhatsappIcon } from './Icons';

type Customer = { name: string; phone: string; email: string; city: string; address: string; notes: string };
type Label = { fr: string; en?: string };
type PublicOrder = {
  reference: string;
  status: string;
  blocked: null | 'shipped' | 'cancelled';
  customer: Customer;
  items: { id: string; name: { fr: string; en: string }; qty: number; price: number; lineTotal: number; choice: OptionChoice; chosen?: { name: Label; label: Label }[] }[];
  subtotal: number;
  shipping: number;
  total: number;
  /** Un article sur mesure attend encore son prix : le total n'est pas complet. */
  quoteOnly?: boolean;
};
/**
 * `custom` : « Sur mesure » choisi (tableau) — les dimensions saisies
 * remplacent le format ; un meuble a aussi une profondeur.
 */
type Line = {
  key: number; id: string; name: string; qty: number; choice: OptionChoice; custom: boolean; dims: Dims;
  /** L'article d'origine, après un changement de produit : pour pouvoir y revenir. */
  was?: Line;
};
type Quote = { subtotal: number; shipping: number; total: number; rejected: string[]; quoteOnly?: boolean };

const T = {
  fr: {
    title: 'Modifier ma commande',
    loading: 'Chargement de votre commande…',
    invalid: 'Ce lien n’est pas valide. Écrivez-nous sur WhatsApp, nous corrigeons la commande pour vous.',
    shipped: 'Votre commande est déjà en route vers le livreur : elle ne peut plus être modifiée en ligne. Écrivez-nous sur WhatsApp, nous nous en occupons.',
    view: 'Ma commande',
    total: 'Total à payer à la livraison',
    waView: (ref: string) => `Bonjour, je vous écris au sujet de ma commande ${ref}.`,
    cancelled: 'Cette commande a été annulée. Écrivez-nous sur WhatsApp pour la relancer.',
    lead: 'Changez de produit, de format, d’encadrement, de couleur de cadre ou de quantité, puis enregistrez. Nous vous confirmons le nouveau total avant l’expédition.',
    items: 'Vos articles',
    remove: 'Retirer',
    swap: 'Changer de produit',
    was: (name: string) => `Remplace : ${name}`,
    undo: 'Annuler le changement',
    needDims: 'Indiquez la largeur et la hauteur pour voir le nouveau total et enregistrer.',
    removed: 'Plus au catalogue',
    qty: 'Quantité',
    delivery: 'Livraison',
    name: 'Nom complet',
    phone: 'Téléphone',
    city: 'Ville',
    cityPlaceholder: 'Tapez votre ville…',
    noMatch: 'Aucune ville trouvée',
    address: 'Adresse',
    notes: 'Précisions (immeuble, étage, appartement)',
    email: 'E-mail (facultatif)',
    before: 'Total actuel',
    after: 'Nouveau total',
    deliveryFee: 'Livraison',
    free: 'Offerte',
    quote: 'Sur devis',
    save: 'Enregistrer les modifications',
    saving: 'Enregistrement…',
    saved: 'C’est noté ! Votre commande est modifiée. Nous vous recontactons pour confirmer le nouveau total avant l’expédition.',
    error: 'Enregistrement impossible. Réessayez, ou écrivez-nous sur WhatsApp.',
    whatsapp: 'Écrire sur WhatsApp',
    waMessage: (ref: string) => `Bonjour, je voudrais modifier ma commande ${ref}.`,
  },
  en: {
    title: 'Edit my order',
    loading: 'Loading your order…',
    invalid: 'This link is not valid. Message us on WhatsApp and we will fix the order for you.',
    shipped: 'Your order is already on its way to the courier and can no longer be edited online. Message us on WhatsApp and we will take care of it.',
    view: 'My order',
    total: 'Total to pay on delivery',
    waView: (ref: string) => `Hello, I am writing about my order ${ref}.`,
    cancelled: 'This order was cancelled. Message us on WhatsApp to place it again.',
    lead: 'Change the product, size, framing, frame colour or quantity, then save. We confirm the new total with you before shipping.',
    items: 'Your items',
    remove: 'Remove',
    swap: 'Change product',
    was: (name: string) => `Replaces: ${name}`,
    undo: 'Undo the change',
    needDims: 'Enter the width and height to see the new total and save.',
    removed: 'No longer available',
    qty: 'Quantity',
    delivery: 'Delivery',
    name: 'Full name',
    phone: 'Phone',
    city: 'City',
    cityPlaceholder: 'Type your city…',
    noMatch: 'No city found',
    address: 'Address',
    notes: 'Details (building, floor, flat)',
    email: 'Email (optional)',
    before: 'Current total',
    after: 'New total',
    deliveryFee: 'Delivery',
    free: 'Free',
    quote: 'On quote',
    save: 'Save changes',
    saving: 'Saving…',
    saved: 'Done! Your order has been updated. We will contact you to confirm the new total before shipping.',
    error: 'Could not save. Please try again, or message us on WhatsApp.',
    whatsapp: 'Message us on WhatsApp',
    waMessage: (ref: string) => `Hello, I would like to change my order ${ref}.`,
  },
};

let nextKey = 1;

/** Faux cadre : pas de couleur de cadre ; une couleur revient avec la caisse américaine. */
function cleanChoice(product: Product, choice: OptionChoice): OptionChoice {
  const out = { ...choice };
  for (const option of optionsOf(product)) {
    if (!optionApplies(product, option, out)) delete out[option.id];
    else if (!out[option.id] && !(option.kind === 'size' && out[CUSTOM_SIZE])) out[option.id] = option.values[0].id;
  }
  return out;
}

/** « 120x80 » (ou « 120x40x80 ») rangé dans la commande -> les cases de saisie. */
const dimsOf = (choice: OptionChoice): Dims => {
  const d = parseCustomSize(choice[CUSTOM_SIZE]);
  return d ? { width: String(d.width), depth: d.depth ? String(d.depth) : '', height: String(d.height) } : emptyDims;
};

/** Les dimensions saisies, ou null tant qu'elles ne sont pas valables. */
const sizeOf = (line: Line) =>
  parseCustomSize([line.dims.width, line.dims.depth, line.dims.height].filter(Boolean).join('x'));

/** Les choix envoyés au serveur : dimensions saisies -> clé « sur-mesure ». */
function choiceOf(line: Line): OptionChoice {
  const out = { ...line.choice };
  delete out[CUSTOM_SIZE];
  const d = line.custom ? sizeOf(line) : null;
  if (d) out[CUSTOM_SIZE] = packCustomSize(d);
  return out;
}

/** Le prix accepté à la commande, tant que l'article n'a pas changé (même règle que le serveur). */
const choiceKey = (c: OptionChoice) => JSON.stringify(Object.entries(c).sort(([a], [b]) => a.localeCompare(b)));
const agreedPrice = (order: PublicOrder, line: Line) =>
  order.items.find((i) => i.id === line.id && choiceKey(i.choice) === choiceKey(line.choice))?.price || 0;

/** La commande en lecture seule : articles tels que notés, total, adresse. */
function OrderSummary({ order, products, locale }: { order: PublicOrder; products: Map<string, Product>; locale: Locale }) {
  const t = T[locale];
  const tr = (l: Label) => l[locale] || l.fr;
  const c = order.customer;
  return (
    <>
      {order.items.map((i, k) => {
        // La photo dans la couleur de cadre choisie, si la fiche en a une.
        const images = products.get(i.id)?.images || [];
        const colour = i.choice.encadrement === 'faux-cadre' ? '' : i.choice.cadre;
        const photo = (colour && images.find((src) => src.includes(`-${colour}.`))) || images[0];
        return (
          <div key={k} style={{ padding: '1rem', display: 'flex', flexWrap: 'wrap', gap: '1rem', alignItems: 'center', border: '1px solid var(--line)', borderRadius: 'var(--radius)', background: 'var(--surface)' }}>
            {photo && <img src={photo} alt="" width={150} style={{ height: 'auto', borderRadius: 6 }} />}
            <div style={{ flex: '1 1 200px', display: 'grid', gap: '.3rem' }}>
              <strong>{tr(i.name)}</strong>
              {(i.chosen || []).map((o) => (
                <div key={o.name.fr} className="small"><span className="muted">{tr(o.name)} :</span> {tr(o.label)}</div>
              ))}
              <div className="small"><span className="muted">{t.qty} :</span> {i.qty}</div>
              {i.lineTotal > 0 && <strong>{formatPrice(i.lineTotal, locale)}</strong>}
            </div>
          </div>
        );
      })}
      <div className="summary">
        <div className="summary__row">
          <span>{t.deliveryFee}</span>
          <span>{order.shipping > 0 ? formatPrice(order.shipping, locale) : t.free}</span>
        </div>
        <div className="summary__row summary__row--total">
          <span>{t.total}</span>
          <span>{order.total > 0 && !order.quoteOnly ? formatPrice(order.total, locale) : t.quote}</span>
        </div>
      </div>
      <div>
        <h2 className="h-3">{t.delivery}</h2>
        {[c.name, c.phone, c.address, c.city, c.notes].filter(Boolean).map((v, k) => <div key={k}>{v}</div>)}
      </div>
    </>
  );
}

export default function OrderSelfEdit({ locale }: { locale: Locale }) {
  const t = T[locale];
  const dict = getDict(locale).products;
  const live = useLiveCatalogue();
  const cities = useCities();
  const cityRef = useRef<HTMLInputElement>(null);

  const [ref, setRef] = useState('');
  const [key, setKey] = useState('');
  const [order, setOrder] = useState<PublicOrder | null>(null);
  const [state, setState] = useState<'loading' | 'invalid' | 'ready' | 'saving' | 'saved'>('loading');
  const [error, setError] = useState('');
  const [customer, setCustomer] = useState<Customer | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [quote, setQuote] = useState<Quote | null>(null);
  /** L'article dont on choisit le remplaçant (clé de ligne). */
  const [swapping, setSwapping] = useState<number | null>(null);

  // La page est statique : la commande se lit dans l'URL, puis dans l'API.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    let r = q.get('ref') || '';
    let k = q.get('cle') || '';
    // Le bouton FR/EN change de page sans garder « ?ref=… » : on s'en souvient.
    try {
      if (r && k) sessionStorage.setItem('order-edit', JSON.stringify([r, k]));
      else [r, k] = JSON.parse(sessionStorage.getItem('order-edit') || '["",""]');
    } catch { /* navigation privée : le lien lui-même suffit */ }
    setRef(r);
    setKey(k);
    if (!r || !k) return void setState('invalid');
    fetch(apiUrl(`/api/orders/${encodeURIComponent(r)}/edit?cle=${encodeURIComponent(k)}`))
      .then((res) => (res.ok ? res.json() : null))
      .then((d: { order?: PublicOrder } | null) => {
        if (!d?.order) return void setState('invalid');
        setOrder(d.order);
        setCustomer({ ...d.order.customer });
        setLines(d.order.items.map((i) => ({
          key: nextKey++,
          id: i.id,
          name: i.name[locale] || i.name.fr,
          qty: i.qty,
          choice: i.choice,
          custom: Boolean(i.choice[CUSTOM_SIZE]),
          dims: dimsOf(i.choice),
        })));
        setState('ready');
      })
      .catch(() => setState('invalid'));
  }, [locale]);

  const byId = useMemo(() => new Map((live?.products || []).map((p) => [p.id, p])), [live]);

  // Les choix enregistrés relus contre la fiche actuelle (faux cadre sans couleur…).
  useEffect(() => {
    if (!live) return;
    setLines((ls) => ls.map((l) => {
      const p = byId.get(l.id);
      return p ? { ...l, choice: cleanChoice(p, l.choice) } : l;
    }));
  }, [live, byId]);

  const payloadKey = JSON.stringify(lines.map((l) => ({ id: l.id, qty: l.qty, options: choiceOf(l) })));
  // Sur mesure sans dimensions valables : rien à enregistrer.
  const missingDims = lines.some((l) => l.custom && !sizeOf(l));

  // Nouveau total : même calcul que le serveur.
  useEffect(() => {
    if (state !== 'ready' || !lines.length || missingDims) return;
    let stale = false;
    const timer = setTimeout(() => {
      fetch(apiUrl(`/api/orders/${encodeURIComponent(ref)}/edit/quote?cle=${encodeURIComponent(key)}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ items: JSON.parse(payloadKey) }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((q: Quote | null) => !stale && setQuote(q))
        .catch(() => {});
    }, 300);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [payloadKey, state, lines.length, missingDims, ref, key]);

  const setLine = (k: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === k ? { ...l, ...patch } : l)));
  const pick = (line: Line) => (optionId: string, valueId: string) => {
    const p = byId.get(line.id);
    const choice = { ...line.choice, [optionId]: valueId };
    delete choice[CUSTOM_SIZE];
    const leaveCustom = p && optionId === sizeOption(p)?.id;
    setLine(line.key, { choice: p ? cleanChoice(p, choice) : choice, ...(leaveCustom ? { custom: false } : {}) });
  };

  /**
   * Remplace l'article. Format, cadre et dimensions sont gardés quand le
   * nouveau produit les propose ; les dimensions d'un duo ne valent pas pour un
   * tableau seul, ni celles d'une toile pour une console.
   */
  const swapFor = (line: Line, next: Product) => {
    const prev = byId.get(line.id);
    const sameKind = prev?.categoryId === next.categoryId;
    const choice = { ...line.choice };
    delete choice[CUSTOM_SIZE];
    const was = line.was || line;
    setLine(line.key, next.id === was.id ? { ...was, was: undefined } : {
      id: next.id,
      name: next.name[locale] || next.name.fr,
      choice: resolveChoice(next, choice),
      custom: sameKind && line.custom,
      dims: sameKind ? line.dims : emptyDims,
      was,
    });
    setSwapping(null);
    // La grille se referme : on ramène le client sur l'article changé.
    requestAnimationFrame(() => document.getElementById(`l${line.key}-card`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  };

  const matchCity = (v: string) => {
    const n = norm(v);
    return n ? cities.find((c) => norm(c) === n) : undefined;
  };
  const cityOk = !cities.length || Boolean(customer && matchCity(customer.city));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!customer || !cityOk) {
      cityRef.current?.focus();
      return;
    }
    setState('saving');
    setError('');
    try {
      const res = await fetch(apiUrl(`/api/orders/${encodeURIComponent(ref)}/edit?cle=${encodeURIComponent(key)}`), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer, items: JSON.parse(payloadKey) }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (d.order) setOrder(d.order);
        setError(d.error || t.error);
        setState('ready');
        return;
      }
      setOrder(d.order);
      setState('saved');
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      setError(t.error);
      setState('ready');
    }
  }

  const wa = waLink((order?.blocked ? t.waView : t.waMessage)(ref || ''));
  const WhatsApp = (
    <a className="btn btn--outline" href={wa} target="_blank" rel="noreferrer">
      <WhatsappIcon size={18} /> {t.whatsapp}
    </a>
  );

  if (state === 'loading') return <p className="muted">{t.loading}</p>;
  if (state === 'invalid' || !order || !customer) {
    return (
      <div className="stack">
        <h1 className="h-1">{t.title}</h1>
        <p className="alert alert--err">{t.invalid}</p>
        <div className="buy-row">{WhatsApp}</div>
      </div>
    );
  }
  if (order.blocked && state !== 'saved') {
    return (
      <div className="stack">
        <h1 className="h-1">{t.view} <small className="muted">{order.reference}</small></h1>
        <p className="alert alert--err">{t[order.blocked]}</p>
        {order.blocked !== 'cancelled' && <OrderSummary order={order} products={byId} locale={locale} />}
        <div className="buy-row">{WhatsApp}</div>
      </div>
    );
  }

  const set = (field: keyof Customer) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setCustomer((c) => (c ? { ...c, [field]: e.target.value } : c));

  return (
    <div className="stack">
      <h1 className="h-1">{t.title} <small className="muted">{order.reference}</small></h1>
      {state === 'saved' ? (
        <>
          <p className="alert alert--ok">{t.saved}</p>
          <p>{t.after} : <strong>{order.total > 0 && !order.quoteOnly ? formatPrice(order.total, locale) : t.quote}</strong></p>
          <div className="buy-row">{WhatsApp}</div>
        </>
      ) : (
        <form className="stack" onSubmit={save}>
          <p className="lede">{t.lead}</p>
          {error && <p className="alert alert--err">{error}</p>}

          <h2 className="h-3">{t.items}</h2>
          {lines.map((line) => {
            const p = byId.get(line.id);
            const scope = `l${line.key}-`;
            const size = p ? sizeOption(p) : undefined;
            const frame = p ? frameOption(p) : undefined;
            const others = p ? optionsOf(p).filter((o) => o !== size && o !== frame) : [];
            const custom = line.custom;
            const standard = p ? dimensionsLabel(p) : '';
            const sizeId = size ? pickedValue(size, line.choice).id : undefined;
            const price = p && !custom ? agreedPrice(order, line) || unitPrice(p, line.choice) : 0;
            return (
              <div key={line.key} id={`${scope}card`} style={{ scrollMarginTop: 'calc(var(--header-h) + 1rem)', padding: '1rem', display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '.9rem', border: '1px solid var(--line)', borderRadius: 'var(--radius)', background: 'var(--surface)' }}>
                <div style={{ display: 'flex', gap: '1rem', alignItems: 'center' }}>
                  {p?.images?.[0] && (
                    <img src={p.images[0]} alt="" width={84} height={84} style={{ objectFit: 'cover', borderRadius: 6 }} />
                  )}
                  <div style={{ flex: 1 }}>
                    <strong>{p?.name[locale] || line.name}</strong>
                    {!p && live && <div className="small muted">{t.removed}</div>}
                    {price > 0 && <div className="small muted">{formatPrice(price, locale)}</div>}
                    {line.was && <div className="small muted">{t.was(line.was.name)}</div>}
                  </div>
                  {lines.length > 1 && (
                    <button type="button" className="btn btn--outline btn--sm" onClick={() => setLines((ls) => ls.filter((l) => l.key !== line.key))}>
                      {t.remove}
                    </button>
                  )}
                </div>

                {live && swapping !== line.key && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.6rem' }}>
                    <button type="button" className="btn btn--outline btn--sm" onClick={() => setSwapping(line.key)}>
                      {t.swap}
                    </button>
                    {line.was && (
                      <button type="button" className="btn btn--outline btn--sm" onClick={() => setLine(line.key, { ...line.was!, was: undefined })}>
                        {t.undo}
                      </button>
                    )}
                  </div>
                )}
                {live && swapping === line.key && (
                  <ProductSwap
                    products={live.products}
                    categories={live.categories}
                    current={p}
                    locale={locale}
                    scope={scope}
                    onPick={(next) => swapFor(line, next)}
                    onClose={() => setSwapping(null)}
                  />
                )}

                {p && size && (
                  <SizePicker
                    product={p}
                    option={size}
                    locale={locale}
                    choice={line.choice}
                    onChange={pick(line)}
                    scope={scope}
                    customActive={custom}
                    custom={
                      <CustomSizeTile
                        group={`${scope}option-${size.id}`}
                        locale={locale}
                        active={custom}
                        onSelect={() => setLine(line.key, { custom: true })}
                      />
                    }
                  />
                )}
                {/* Un meuble sans formats : ses dimensions, ou celles du client. */}
                {p && !size && (
                  <fieldset className="option">
                    <legend className="option__name">{dict.sizeTitle}</legend>
                    <div className="size-grid">
                      <label className={`size-opt${custom ? '' : ' is-active'}`} htmlFor={`${scope}standard`}>
                        <input
                          id={`${scope}standard`}
                          type="radio"
                          name={`${scope}size-mode`}
                          checked={!custom}
                          onChange={() => {
                            const choice = { ...line.choice };
                            delete choice[CUSTOM_SIZE];
                            setLine(line.key, { custom: false, choice });
                          }}
                        />
                        <b>{dict.sizeStandard}</b>
                        {standard && <span>{standard}</span>}
                      </label>
                      <CustomSizeTile
                        group={`${scope}size-mode`}
                        locale={locale}
                        active={custom}
                        onSelect={() => setLine(line.key, { custom: true })}
                      />
                    </div>
                  </fieldset>
                )}
                {p && custom && (
                  <fieldset className="option">
                    <CustomSizeFields
                      locale={locale}
                      dims={line.dims}
                      onChange={(dims) => setLine(line.key, { dims })}
                      /* Un tableau n'a pas de profondeur à donner ; un meuble si. */
                      showDepth={!size}
                      invalid={!sizeOf(line) && [line.dims.width, line.dims.depth, line.dims.height].some(Boolean)}
                    />
                  </fieldset>
                )}
                {p && others.map((o) => (
                  <OptionPicker key={o.id} product={p} option={o} locale={locale} choice={line.choice} onChange={pick(line)} sizeId={sizeId} scope={scope} />
                ))}
                {p && frame && optionApplies(p, frame, line.choice) && (
                  <FramePicker product={p} option={frame} locale={locale} choice={line.choice} onChange={pick(line)} sizeId={sizeId} scope={scope} />
                )}

                <div className="qty-row">
                  <span className="small muted">{t.qty}</span>
                  <div className="qty">
                    <button type="button" aria-label="−" disabled={line.qty <= 1} onClick={() => setLine(line.key, { qty: line.qty - 1 })}>
                      <MinusIcon />
                    </button>
                    <span>{line.qty}</span>
                    <button type="button" aria-label="+" disabled={line.qty >= 99} onClick={() => setLine(line.key, { qty: line.qty + 1 })}>
                      <PlusIcon />
                    </button>
                  </div>
                </div>
              </div>
            );
          })}

          <h2 className="h-3">{t.delivery}</h2>
          <div className="field--row">
            <div className="field">
              <label htmlFor="se-name">{t.name} *</label>
              <input id="se-name" required maxLength={50} autoComplete="name" value={customer.name} onChange={set('name')} />
            </div>
            <div className="field">
              <label htmlFor="se-phone">{t.phone} *</label>
              <input id="se-phone" type="tel" required maxLength={40} autoComplete="tel" value={customer.phone} onChange={set('phone')} />
            </div>
          </div>
          <div className="field--row">
            <div className="field">
              <label htmlFor="se-city-pick">{t.city} *</label>
              <CityCombobox
                ref={cityRef}
                cities={cities}
                value={customer.city}
                onChange={(city) => setCustomer((c) => (c ? { ...c, city } : c))}
                onCommit={() => {
                  const m = matchCity(customer.city);
                  if (m && m !== customer.city) setCustomer((c) => (c ? { ...c, city: m } : c));
                }}
                placeholder={t.cityPlaceholder}
                noMatch={t.noMatch}
                invalid={Boolean(customer.city && !cityOk)}
                describedBy=""
              />
            </div>
            <div className="field">
              <label htmlFor="se-email">{t.email}</label>
              <input id="se-email" type="email" maxLength={160} value={customer.email} onChange={set('email')} />
            </div>
          </div>
          <div className="field">
            <label htmlFor="se-address">{t.address} *</label>
            <input id="se-address" required maxLength={100} value={customer.address} onChange={set('address')} />
          </div>
          <div className="field">
            <label htmlFor="se-notes">{t.notes}</label>
            <input id="se-notes" maxLength={100} value={customer.notes} onChange={set('notes')} />
          </div>

          <div className="summary">
            <div className="summary__row">
              <span>{t.before}</span>
              <span>{order.total > 0 && !order.quoteOnly ? formatPrice(order.total, locale) : t.quote}</span>
            </div>
            {missingDims && <p className="small" role="status">{t.needDims}</p>}
            {quote && !missingDims && (
              <>
                <div className="summary__row">
                  <span>{t.deliveryFee}</span>
                  <span>{quote.shipping > 0 ? formatPrice(quote.shipping, locale) : t.free}</span>
                </div>
                <div className="summary__row summary__row--total">
                  <span>{t.after}</span>
                  <span>{quote.total > 0 && !quote.quoteOnly ? formatPrice(quote.total, locale) : t.quote}</span>
                </div>
              </>
            )}
            <button type="submit" className="btn btn--primary btn--block" style={{ marginTop: '1rem' }} disabled={state === 'saving' || !lines.length || missingDims}>
              {state === 'saving' ? t.saving : t.save}
            </button>
          </div>
          <div className="buy-row">{WhatsApp}</div>
        </form>
      )}
    </div>
  );
}
