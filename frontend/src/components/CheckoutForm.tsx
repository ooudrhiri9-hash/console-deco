'use client';

import Link from '@/components/Link';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { Locale } from '@/i18n/config';
import { getDict } from '@/i18n/dictionaries';
import { apiUrl } from '@/config/api';
import { routes } from '@/lib/routes';
import { formatPrice } from '@/lib/format';
import { choiceLabels } from '@/lib/options';
import type { OrderCustomer } from '@/lib/whatsapp';
import { site } from '@/config/site';
import { track } from '@/lib/pixel';
import { metaIds } from '@/lib/leads';
import { conversion } from '@/lib/gtag';
import { saveLastOrder } from '@/lib/lastOrder';
import { useCart } from './CartProvider';
import CityCombobox, { norm } from './CityCombobox';

type State = 'idle' | 'sending' | 'sent' | 'error';

const EMPTY: OrderCustomer = { name: '', phone: '', email: '', city: '', address: '', notes: '' };

const SEP = String.raw`(?: |\.|-)?`;
const PHONE_PATTERN = String.raw`\s*(?:(?:\+|00)?212${SEP}(?:\(?0\)?)?${SEP}|0)[5-7](?:${SEP}[0-9]){8}\s*`;

/**
 * Forcelog's own city names (« Casablanca - Maarif »…), so the order carries a
 * city the courier knows. Empty while loading or if the API is down: the box
 * then stays free text and the admin fixes the city before shipping.
 */
export function useCities() {
  const [cities, setCities] = useState<string[]>([]);
  useEffect(() => {
    let alive = true;
    fetch(apiUrl('/api/cities'))
      .then((r) => (r.ok ? r.json() : null))
      .then((d: { cities?: string[] } | null) => {
        // Forcelog lists some cities twice (« Bouarfa »…): one row each.
        if (alive && Array.isArray(d?.cities)) setCities([...new Set(d.cities)]);
      })
      .catch(() => {});
    return () => { alive = false; };
  }, []);
  return cities;
}

export default function CheckoutForm({ locale }: { locale: Locale }) {
  const t = getDict(locale);
  const { lines, subtotal, clear, ready } = useCart();
  const [customer, setCustomer] = useState<OrderCustomer>(EMPTY);
  const [state, setState] = useState<State>('idle');
  const router = useRouter();
  const cities = useCities();
  const cityRef = useRef<HTMLInputElement>(null);

  // The exact Forcelog spelling for what was typed (« casa maarif » → « Casablanca - Maarif »).
  const matchCity = (v: string) => {
    const n = norm(v);
    return n ? cities.find((c) => norm(c) === n) : undefined;
  };
  const cityOk = !cities.length || Boolean(matchCity(customer.city));
  useEffect(() => {
    cityRef.current?.setCustomValidity(customer.city && !cityOk ? t.checkout.cityInvalid : '');
  }, [customer.city, cityOk, t.checkout.cityInvalid]);

  const set = (k: keyof OrderCustomer) => (e: { target: { value: string } }) =>
    setCustomer((c) => ({ ...c, [k]: e.target.value }));

  const orderLines = lines.map((l) => ({
    id: l.product.id,
    name: l.product.name[locale],
    qty: l.qty,
    price: l.price,
    // L'API ne reçoit que des identifiants et relit le supplément dans la fiche ;
    // les libellés ne servent qu'au récapitulatif de /merci/, côté navigateur.
    options: l.choice,
    picked: choiceLabels(l.product, l.choice, locale),
  }));

  // Pixel : ce que contient la commande, pour InitiateCheckout et Purchase.
  const pixelOrder = () => ({
    content_ids: lines.map((l) => l.product.id),
    content_type: 'product',
    num_items: lines.reduce((n, l) => n + l.qty, 0),
    value: subtotal,
  });

  // Une seule fois par visite de la page, une fois le panier relu.
  const checkoutTracked = useRef(false);
  useEffect(() => {
    if (!ready || !lines.length || checkoutTracked.current) return;
    checkoutTracked.current = true;
    track('InitiateCheckout', pixelOrder());
  }, [ready, lines.length]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (!cityOk) {
      cityRef.current?.reportValidity();
      return;
    }
    const sent = { ...customer, city: matchCity(customer.city) || customer.city.trim() };
    setState('sending');
    try {
      const res = await fetch(apiUrl('/api/orders'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          locale,
          customer: sent,
          // Prices are recomputed from the catalogue server-side; what we send
          // is only what the customer was shown, kept for support calls.
          // `picked` ne part pas : ce sont les libellés affichés, que l'API
          // relit elle-même depuis la fiche à partir des identifiants.
          items: orderLines.map(({ picked, ...line }) => line),
          payment: 'cod',
          // Les identifiants Meta du navigateur : l'API renvoie le même achat
          // côté serveur (API Conversions), dédoublonné avec celui du pixel.
          tracking: { ...metaIds(), pageUrl: window.location.href },
        }),
      });
      const data = (await res.json().catch(() => null)) as { reference?: string; error?: string } | null;
      if (!res.ok) throw new Error(data?.error || String(res.status));
      // Avant clear() : le panier vidé enverrait une commande à 0.
      // La référence relie chaque achat vu dans Meta à sa commande dans /admin.
      const reference = data?.reference;
      track(
        'Purchase',
        reference ? { ...pixelOrder(), order_id: reference } : pixelOrder(),
        reference ? `order-${reference}` : undefined,
      );
      conversion('purchase', { value: subtotal, transactionId: data?.reference });
      // /merci/ récapitule la commande alors que le panier est déjà vidé.
      saveLastOrder({
        reference: data?.reference || '',
        customer: { name: sent.name, city: sent.city, address: sent.address },
        lines: orderLines.map(({ name, qty, price, picked }) => ({ name, qty, price, picked })),
        subtotal,
      });
      setState('sent');
      // replace : le bouton Retour ne ramène pas sur un formulaire au panier vide.
      router.replace(routes.thanks(locale));
      clear();
    } catch {
      // API down, or the domain missing from ALLOWED_ORIGINS — the visitor
      // still has the WhatsApp route, the channel most clients actually use.
      setState('error');
    }
  }

  if (!ready) return <div className="empty-state">{t.common.loading}</div>;

  // Le temps que /merci/ s'affiche, plutôt qu'un « panier vide » trompeur.
  if (state === 'sent') return <div className="empty-state">{t.common.loading}</div>;

  if (!lines.length) {
    return (
      <div className="empty-state stack">
        <p>{t.checkout.emptyCart}</p>
        <Link href={routes.products(locale)} className="btn btn--primary">
          {t.cart.emptyCta}
        </Link>
      </div>
    );
  }

  return (
    <div className="cart-layout">
      <form onSubmit={onSubmit} noValidate={false}>
        {/* Les bulles d'appel et de WhatsApp sont masquées sur cette page : le
            numéro est donc donné ici, cliquable, si l'envoi échoue. */}
        {state === 'error' && (
          <div className="alert alert--err">
            {t.checkout.errorText}{' '}
            <a href={`tel:${site.phoneHref}`} style={{ whiteSpace: 'nowrap', textDecoration: 'underline' }}>
              {site.phone}
            </a>
          </div>
        )}

        <div className="field--row">
          <div className="field">
            <label htmlFor="name">{t.checkout.name} *</label>
            <input id="name" name="name" required maxLength={50} autoComplete="name" value={customer.name} onChange={set('name')} />
          </div>
          <div className="field">
            <label htmlFor="phone">{t.checkout.phone} *</label>
            <input
              id="phone"
              name="phone"
              type="tel"
              required
              autoComplete="tel"
              inputMode="tel"
              placeholder="06 00 00 00 00"
              // Même règle que l'API (moroccanPhone) : 05/06/07, +212 ou 00212.
              pattern={PHONE_PATTERN}
              title={t.checkout.phoneHint}
              value={customer.phone}
              onChange={set('phone')}
            />
          </div>
        </div>

        <div className="field--row">
          <div className="field">
            <label htmlFor="dest-pick">{t.checkout.city} *</label>
            <CityCombobox
              ref={cityRef}
              cities={cities}
              value={customer.city}
              onChange={(city) => setCustomer((c) => ({ ...c, city }))}
              // Picked or typed exactly: show Forcelog's spelling.
              onCommit={() => {
                const m = matchCity(customer.city);
                if (m && m !== customer.city) setCustomer((c) => ({ ...c, city: m }));
              }}
              placeholder={t.checkout.cityPlaceholder}
              noMatch={t.checkout.cityNoMatch}
              invalid={Boolean(customer.city && !cityOk)}
              describedBy="city-hint"
            />
            <small id="city-hint" className={`field__hint${customer.city && !cityOk ? ' field__hint--err' : ''}`}>
              {customer.city && !cityOk ? t.checkout.cityInvalid : t.checkout.cityHint}
            </small>
          </div>
          <div className="field">
            <label htmlFor="email">{t.checkout.email}</label>
            <input id="email" name="email" type="email" autoComplete="email" value={customer.email} onChange={set('email')} />
          </div>
        </div>

        <div className="field">
          <label htmlFor="address">{t.checkout.address} *</label>
          <input
            id="address"
            name="address"
            required
            maxLength={100}
            autoComplete="street-address"
            placeholder={t.checkout.addressPlaceholder}
            value={customer.address}
            onChange={set('address')}
            aria-describedby="address-hint"
          />
          <small id="address-hint" className="field__hint">
            {t.checkout.addressHint} <span className="field__count">{customer.address.length}/100</span>
          </small>
        </div>

        <div className="field">
          <label htmlFor="notes">{t.checkout.notes}</label>
          <input
            id="notes"
            name="notes"
            maxLength={100}
            placeholder={t.checkout.notesPlaceholder}
            value={customer.notes}
            onChange={set('notes')}
          />
        </div>

        <p className="form-note">{t.checkout.payLabel}</p>

        <div className="buy-row">
          {/* Une seule action ici. L'ancien bouton « Envoyer via WhatsApp »
              (« le plus rapide ») détournait les acheteurs du formulaire, et
              une commande partie sur WhatsApp n'arrive jamais dans /admin. */}
          <button type="submit" className="btn btn--primary" disabled={state === 'sending'}>
            {state === 'sending' ? t.checkout.submitting : t.checkout.submit}
          </button>
        </div>
      </form>

      <aside className="summary">
        <h2 className="h-3" style={{ marginBottom: '1rem' }}>
          {t.checkout.summary}
        </h2>
        {lines.map(({ product, qty, choice, key, price }) => (
          <div className="summary__row" key={key}>
            <span>
              {product.name[locale]} × {qty}
              {choiceLabels(product, choice, locale).map((o) => (
                <em className="summary__opt" key={o.name}>
                  {o.name} : {o.label}
                </em>
              ))}
            </span>
            <span>{price > 0 ? formatPrice(price * qty, locale) : t.common.onRequest}</span>
          </div>
        ))}
        <div className="summary__row summary__row--total">
          <span>{t.cart.total}</span>
          <span>{subtotal > 0 ? formatPrice(subtotal, locale) : t.common.onRequest}</span>
        </div>

        {lines.some((l) => l.price === 0) && <p className="small muted">{t.cart.quoteNote}</p>}
        <p className="small muted" style={{ marginTop: '1rem' }}>
          {t.checkout.intro}
        </p>
      </aside>
    </div>
  );
}
