import {Skeleton} from '@plunk/ui';
import {useRouter} from 'next/router';
import {useEffect} from 'react';

import {DashboardLayout} from '../../components/DashboardLayout';
import {publishHref, readPublishView} from '../../lib/publishView';

/** `/publish` opens the view the user last used (list, calendar or board), keeping a channel and the filters in the address. */
export default function PublishIndexPage() {
  const router = useRouter();
  useEffect(() => {
    if (!router.isReady) return;
    const channel = typeof router.query.channel === 'string' ? router.query.channel : null;
    const phone = typeof window.matchMedia === 'function' && window.matchMedia('(max-width: 767px)').matches;
    const target = publishHref(readPublishView(), {phone, channelId: channel});
    const rest = new URLSearchParams();
    for (const [key, value] of Object.entries(router.query)) {
      if (key === 'channel') continue;
      for (const item of Array.isArray(value) ? value : [value]) if (item !== undefined) rest.append(key, item);
    }
    const extra = rest.toString();
    void router.replace(extra ? `${target}${target.includes('?') ? '&' : '?'}${extra}` : target);
  }, [router]);
  return <DashboardLayout><Skeleton className="h-28 w-full" /></DashboardLayout>;
}
