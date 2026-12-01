import type { Metadata } from 'next';
import { SharedCourierPage } from '@/components/delivery/SharedCourierPage';

export const metadata: Metadata = {
  title: 'Foody · Delivery',
  description: 'Open a delivery route shared with you.',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

/** Public entry point for the existing Courier Mode itinerary. */
export default function Page() {
  return <SharedCourierPage />;
}
