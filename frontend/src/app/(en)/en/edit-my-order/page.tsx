import type { Metadata } from 'next';
import OrderEditPageView from '@/views/OrderEditPageView';
import { buildMetadata } from '@/lib/seo';
import { alternates, routes } from '@/lib/routes';

const LOCALE = 'en' as const;

export const metadata: Metadata = {
  ...buildMetadata({
    locale: LOCALE,
    title: "Edit my order | MAISON DÉCO",
    description: "Change the size, frame or quantity of your order.",
    path: routes.orderEdit(LOCALE),
    alternates: alternates(LOCALE, 'orderEdit'),
  }),
  // Lien personnel : jamais indexé.
  robots: { index: false, follow: false },
};

export default function Page() {
  return <OrderEditPageView locale={LOCALE} />;
}
