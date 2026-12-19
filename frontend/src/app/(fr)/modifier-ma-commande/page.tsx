import type { Metadata } from 'next';
import OrderEditPageView from '@/views/OrderEditPageView';
import { buildMetadata } from '@/lib/seo';
import { alternates, routes } from '@/lib/routes';

const LOCALE = 'fr' as const;

export const metadata: Metadata = {
  ...buildMetadata({
    locale: LOCALE,
    title: "Modifier ma commande | MAISON DÉCO",
    description: "Corrigez le format, le cadre ou la quantité de votre commande.",
    path: routes.orderEdit(LOCALE),
    alternates: alternates(LOCALE, 'orderEdit'),
  }),
  // Lien personnel : jamais indexé.
  robots: { index: false, follow: false },
};

export default function Page() {
  return <OrderEditPageView locale={LOCALE} />;
}
