/** Shapes the back office receives from /api/admin. */
import type { Category, Product } from '@/types';

/** A product as the admin sees it: the shop never receives `active`. */
export type AdminProduct = Product & {
  active?: boolean;
  createdAt?: string;
  updatedAt?: string;
};

export type AdminCategory = Category;

export type OrderStatus = 'nouvelle' | 'confirmee' | 'expediee' | 'livree' | 'annulee';

export type OrderLine = {
  id: string;
  slug: string;
  name: { fr: string; en: string };
  qty: number;
  price: number;
  lineTotal: number;
  /** Price the cart displayed, kept only when the catalogue disagreed. */
  quotedPrice?: number;
  /** Choices resolved by the API (cadre, format, sur mesure…). */
  options?: OrderLineOption[];
};

export type OrderLineOption = {
  id: string;
  name: { fr: string; en: string };
  valueId: string;
  label: { fr: string; en: string };
  extra: number;
  /** Value id the cart asked for, kept only when it no longer existed. */
  requested?: string;
};

export type Order = {
  reference: string;
  locale: 'fr' | 'en';
  customer: {
    name: string;
    phone: string;
    email: string;
    city: string;
    address: string;
    notes: string;
  };
  items: OrderLine[];
  subtotal: number;
  shipping: number;
  total: number;
  payment: string;
  quoteOnly: boolean;
  rejected: string[];
  status: OrderStatus;
  adminNote?: string;
  /** Outcome of the WhatsApp confirmation message (absent on older orders). */
  whatsapp?: {
    status: 'disabled' | 'sent' | 'delivered' | 'read' | 'failed';
    at: string;
    to?: string;
    messageId?: string;
    error?: string;
  };
  /** Set when the customer answered the confirmation themselves. */
  confirmation?: { by: 'whatsapp'; result: OrderStatus; at: string } | null;
  /** 'whatsapp' = sale closed in a chat and typed in by hand; absent = website order. */
  channel?: 'whatsapp';
  /** « MD-XXXX » reference from the chat, when the customer clicked a site button. */
  leadRef?: string;
  /** Outcome of the server-side Purchase sent to Meta (Conversions API). */
  capi?: {
    purchase?: {
      status: 'disabled' | 'sent' | 'failed';
      at: string;
      eventId: string;
      error?: string;
      test?: boolean;
    };
  };
  /** Forcelog parcel (« Envoyer à Forcelog »), kept up to date by its webhook. */
  forcelog?: {
    trackingNumber?: string;
    cityName?: string;
    city?: string;
    sentAt?: string;
    /** Last refusal from Forcelog, when the parcel could not be created. */
    error?: string;
    failedAt?: string;
    /** Latest status from the webhook (IN_PROGRESS, DELIVERED, RELAUNCH…). */
    parcelStatus?: string;
    secondaryStatus?: string;
    statusAt?: string;
    /** Refused, returned or cancelled: needs the shop owner. */
    problem?: boolean;
    /** « Demander un ramassage » made for this parcel. */
    pickupRequestedAt?: string;
    history?: { event: string; status: string; secondary: string; at: string; code?: string }[];
    /** Above 2500 DH: one entry per ticket (trackingNumber above is the first). */
    parcels?: {
      trackingNumber: string;
      /** Amount collected on this ticket (DH). */
      cod: number;
      parcelStatus?: string;
      secondaryStatus?: string;
      statusAt?: string;
      problem?: boolean;
      cancelled?: boolean;
    }[];
    /** Some tickets were refused and one created could not be deleted. */
    incomplete?: boolean;
    /** Several orders of one customer in this parcel: their references, and the amount for all. */
    group?: string[];
    cod?: number;
  } | null;
  /** Parcels cancelled with « Annuler le colis Forcelog » (before a corrected resend). */
  forcelogCancelled?: (NonNullable<Order['forcelog']> & { cancelledAt: string })[];
  /** The same customer's other orders that could share the parcel (admin list only). */
  sameClient?: {
    reference: string; status: OrderStatus; createdAt: string; total: number; quoteOnly: boolean;
    city: string; address: string; trackingNumber?: string;
  }[];
  /** Key of the customer's « Modifier ma commande » link (admin list only). */
  editKey?: string;
  /** Last time the customer changed the order through that link. */
  clientEditedAt?: string;
  /** Previous versions, one per change made by the customer. */
  edits?: { at: string; customer: Order['customer']; items: OrderLine[]; total: number }[];
  createdAt: string;
  updatedAt: string;
};

export type Message = {
  id: string;
  name: string;
  email: string;
  phone: string;
  subject: string;
  body: string;
  locale: 'fr' | 'en';
  read: boolean;
  createdAt: string;
};

export type Stats = {
  products: number;
  productsLive: number;
  productsWithoutPrice: number;
  productsWithoutImage: number;
  categories: number;
  orders: number;
  ordersOpen: number;
  revenue: number;
  averageBasket: number;
  messagesUnread: number;
};

export type Dashboard = {
  stats: Stats;
  chart: Array<{ day: string; orders: number; revenue: number }>;
  recentOrders: Order[];
};

export type Settings = {
  brand: string;
  brandShort: string;
  baseline: { fr: string; en: string };
  url: string;
  phone: string;
  phoneHref: string;
  whatsapp: string;
  email: string;
  /** Where Forcelog collects the parcels (private, admin only). */
  pickup?: { city: string; address: string; phone: string };
  address: { street: string; city: string; region: string; postalCode: string; country: string };
  hours: { fr: string; en: string };
  social: { instagram: string; facebook: string; tiktok: string };
  currency: string;
  currencyLabel: string;
  freeShippingThreshold: number;
  shippingFlatRate: number;
  announcement: { fr: string; en: string };
};

export const STATUS_LABEL: Record<OrderStatus, string> = {
  nouvelle: 'Nouvelle',
  confirmee: 'Confirmée',
  expediee: 'Expédiée',
  livree: 'Livrée',
  annulee: 'Annulée',
};
