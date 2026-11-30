'use client';

import type { Locale } from '@/i18n/config';
import { getDict } from '@/i18n/dictionaries';
import { choiceLabels } from '@/lib/options';
import { onWhatsappClick } from '@/lib/leads';
import { cartQuestionMessage, waLink } from '@/lib/whatsapp';
import { useCart } from './CartProvider';
import { CashIcon, PhoneIcon, TruckIcon, WhatsappIcon } from './Icons';

const ICONS = [CashIcon, TruckIcon, PhoneIcon];

/**
 * Paiement, livraison, délai : les trois réponses qu'un acheteur cherche
 * avant de passer au formulaire. Mesuré du 18 au 28 novembre 2026 : 98 ajouts
 * au panier pour 19 passages au formulaire — la fuite principale du tunnel.
 */
export function CartReassurance({ locale }: { locale: Locale }) {
  const t = getDict(locale);
  return (
    <ul className="cart-reassure">
      {t.cart.reassure.map((r, i) => {
        const Icon = ICONS[i] || CashIcon;
        return (
          <li key={r.title}>
            <Icon size={20} />
            <span>
              <strong>{r.title}</strong>
              <small>{r.text}</small>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Pour l'acheteur qui hésite — surtout sur une console à 3 550 DH : une
 * question sur WhatsApp plutôt qu'un onglet fermé. Le message emporte le
 * panier, et la référence MD-XXXX relie la vente à la pub (lib/leads.ts).
 */
export function CartWhatsapp({ locale }: { locale: Locale }) {
  const t = getDict(locale);
  const { lines, subtotal } = useCart();
  const message = cartQuestionMessage(
    lines.map((l) => ({
      id: l.product.id,
      name: l.product.name[locale],
      qty: l.qty,
      price: l.price,
      picked: choiceLabels(l.product, l.choice, locale),
    })),
    locale,
  );
  const track = onWhatsappClick('whatsapp_cart', message, locale, {
    content_ids: lines.map((l) => l.product.id),
    value: subtotal,
  });
  return (
    <div className="cart-ask">
      <span className="cart-ask__title">{t.cart.askTitle}</span>
      <a
        href={waLink(message)}
        target="_blank"
        rel="noopener noreferrer"
        className="btn btn--whatsapp-soft btn--block"
        // Le panneau reste ouvert : au retour de WhatsApp, le bouton
        // « Commander » est toujours là.
        onClick={track}
      >
        <WhatsappIcon size={18} />
        {t.cart.askCta}
      </a>
    </div>
  );
}
