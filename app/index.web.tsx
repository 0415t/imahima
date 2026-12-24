import { useRouter } from 'expo-router';

import { PortfolioPage } from '@/components/portfolio/portfolio-page';
import { useEntryAuth } from '@/lib/entry-auth';

// Web-only route: native entry, app screens and authentication guards stay unchanged.
export default function PortfolioScreen() {
  const router = useRouter();
  const entry = useEntryAuth();

  return <PortfolioPage entry={entry} onOpenApp={() => {
    if (entry.retry) entry.retry();
    else if (entry.destination) router.push(entry.destination);
  }} />;
}
