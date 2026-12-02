import type { Metadata } from 'next';
import { headers } from 'next/headers';
import { SharedCourierPage } from '@/components/delivery/SharedCourierPage';

const shareCopy = {
  en: { title: 'Foody · Delivery route', description: 'Open the delivery route shared with you.', locale: 'en_US' },
  fr: { title: 'Foody · Tournée de livraison', description: 'Ouvrir l’itinéraire partagé', locale: 'fr_FR' },
  he: { title: 'Foody · מסלול משלוחים', description: 'פתיחת מסלול המשלוחים ששותף איתך', locale: 'he_IL' },
} as const;

/** Describes the share card without using the private link fragment. */
export async function generateMetadata({ searchParams }: { searchParams: Promise<{ lang?: string }> }): Promise<Metadata> {
  const { lang } = await searchParams;
  const { title, description, locale } = shareCopy[lang === 'fr' || lang === 'he' ? lang : 'en'];
  const host = (await headers()).get('host');
  const metadataBase = new URL(host === 'dev-admin.foody-pos.co.il' ? 'https://dev-admin.foody-pos.co.il' : 'https://admin.foody-pos.co.il');
  const image = '/brand/courier-route-card.png';
  return {
    metadataBase, title, description,
    openGraph: { type: 'website', title, description, locale, images: [{ url: image, width: 1200, height: 630, alt: title }] },
    twitter: { card: 'summary_large_image', title, description, images: [image] },
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
  };
}

/** Public entry point for the existing Courier Mode itinerary. */
export default function Page() {
  return <SharedCourierPage />;
}
