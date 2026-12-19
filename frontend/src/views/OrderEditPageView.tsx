import type { Locale } from '@/i18n/config';
import OrderSelfEdit from '@/components/OrderSelfEdit';

export default function OrderEditPageView({ locale }: { locale: Locale }) {
  return (
    <div className="container section--tight" style={{ maxWidth: 820 }}>
      <OrderSelfEdit locale={locale} />
    </div>
  );
}
