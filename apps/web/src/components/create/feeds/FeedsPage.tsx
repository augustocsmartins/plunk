import type {RssDirectoryDto, RssFeedItemDto, RssFeedsPageDto} from '@plunk/types';
import {Badge, Button, ConfirmDialog, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, EmptyState, Input, Skeleton} from '@plunk/ui';
import {ExternalLink, FolderPlus, Lightbulb, Loader2, Plus, Rss, RefreshCw, Trash2} from 'lucide-react';
import {useRouter} from 'next/router';
import {useEffect, useState} from 'react';
import {toast} from 'sonner';
import useSWR from 'swr';

import {useTranslation} from '../../../lib/i18n';
import {addFeed, createCollection, deleteCollection, deleteFeed, fetchItems, type FeedScope, refreshFeeds, renameCollection, rssDirectoryKey, rssKey, saveItemAsIdea, updateFeed} from '../../../lib/rss/rssApi';

const ERRORS: Record<string, string> = {
  not_a_feed: "This address doesn't look like an RSS, Atom or JSON feed.",
  unreachable: "We couldn't reach this feed. Check the address and try again.",
  blocked_url: 'This address is not allowed.',
};

const DIRECTORY_LABELS: Record<string, string> = {favorites: 'Favorites', tech: 'Technology', news: 'News', business: 'Business', art_media: 'Art and media', entertainment: 'Entertainment', science: 'Science'};

const messageOf = (error: unknown, fallback: string): string => (error instanceof Error && error.message ? error.message : fallback);

function AddFeedDialog({open, onOpenChange, collectionId, onAdded}: {open: boolean; onOpenChange: (open: boolean) => void; collectionId: string | null; onAdded: () => void}) {
  const {t} = useTranslation();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const {data} = useSWR<{success: true; data: RssDirectoryDto[]}>(open ? rssDirectoryKey : null, {revalidateOnFocus: false});
  const submit = async (address: string) => {
    setBusy(address);
    try {
      await addFeed(address, collectionId);
      setUrl('');
      onAdded();
      onOpenChange(false);
    } catch (error) {
      toast.error(t(messageOf(error, 'Something went wrong.')));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-xl" data-testid="feeds-add-dialog">
        <DialogHeader>
          <DialogTitle>{t('Add a feed')}</DialogTitle>
          <DialogDescription>{t('Paste the address of a feed or of a site that has one.')}</DialogDescription>
        </DialogHeader>
        <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (url.trim()) void submit(url.trim()); }}>
          <Input value={url} onChange={event => setUrl(event.target.value)} placeholder="https://example.com/feed.xml" aria-label={t('Feed address')} data-testid="feeds-add-url" />
          <Button type="submit" disabled={busy !== null || url.trim() === ''}>{busy === url.trim() ? <Loader2 className="size-4 animate-spin" /> : t('Add')}</Button>
        </form>
        <div className="space-y-4">
          {data?.data.map(group => (
            <section key={group.key} data-testid={`feeds-directory-${group.key}`}>
              <h3 className="mb-1 text-xs font-semibold uppercase tracking-wide text-neutral-500">{t(DIRECTORY_LABELS[group.key] ?? group.key)}</h3>
              <ul className="divide-y divide-neutral-100">
                {group.entries.map(entry => (
                  <li key={entry.url} className="flex items-center justify-between gap-3 py-1.5 text-sm">
                    <span className="min-w-0 truncate">{entry.name}</span>
                    {entry.subscribed ? <Badge variant="secondary">{t('Added')}</Badge> : <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void submit(entry.url)}>{busy === entry.url ? <Loader2 className="size-4 animate-spin" /> : t('Add')}</Button>}
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
        <DialogFooter><Button variant="ghost" onClick={() => onOpenChange(false)}>{t('Close')}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ItemRow({item, onSaved}: {item: RssFeedItemDto; onSaved: () => void}) {
  const {t, locale} = useTranslation();
  const [saving, setSaving] = useState(false);
  const save = async () => {
    setSaving(true);
    try {
      await saveItemAsIdea(item.id);
      toast.success(t('Saved as an idea'));
      onSaved();
    } catch (error) {
      toast.error(t(messageOf(error, 'Something went wrong.')));
    } finally {
      setSaving(false);
    }
  };
  return (
    <li className="flex gap-3 rounded-xl border border-neutral-200 p-3" data-testid={`feed-item-${item.id}`}>
      {item.image_url && (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={item.image_url} alt="" className="size-20 shrink-0 rounded-md object-cover" loading="lazy" referrerPolicy="no-referrer" />
      )}
      <div className="min-w-0 flex-1 space-y-1">
        <p className="text-xs text-neutral-500">{item.feed.title} · {new Date(item.published_at).toLocaleDateString(locale)}{item.author ? ` · ${item.author}` : ''}</p>
        <p className="font-medium leading-snug">{item.title}</p>
        {item.excerpt && <p className="line-clamp-2 text-sm text-neutral-600">{item.excerpt}</p>}
        <div className="flex flex-wrap gap-2 pt-1">
          <Button size="sm" variant="outline" disabled={saving} onClick={() => void save()} data-testid={`feed-item-save-${item.id}`}>{saving ? <Loader2 className="size-4 animate-spin" /> : <Lightbulb className="size-4" />}{t('Save as idea')}</Button>
          {item.url && <Button asChild size="sm" variant="ghost"><a href={item.url} target="_blank" rel="noopener noreferrer"><ExternalLink className="size-4" />{t('Open')}</a></Button>}
        </div>
      </div>
    </li>
  );
}

/**
 * The Feeds tab of the Create area (TryPost `pages/create/Feeds.vue`): the feeds and collections of the workspace on one side, the newest items of the
 * scope on the other. An item is saved as an idea (feeds never publish by themselves). A feed or collection is chosen on the address.
 */
export function FeedsPage() {
  const {t} = useTranslation();
  const router = useRouter();
  const scope: FeedScope = {feed: typeof router.query.feed === 'string' ? router.query.feed : undefined, collection: typeof router.query.collection === 'string' ? router.query.collection : undefined};
  const {data, mutate, isLoading} = useSWR<{success: true; data: RssFeedsPageDto}>(rssKey(scope), {keepPreviousData: true, revalidateOnFocus: false});
  const page = data?.data;
  const [more, setMore] = useState<RssFeedItemDto[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<{kind: 'feed' | 'collection'; id: string; name: string} | null>(null);
  const [collectionName, setCollectionName] = useState<string | null>(null);

  // A fresh page of the scope starts the list over; what was loaded with "Load more" is dropped.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setMore([]);
    setCursor(page?.nextCursor ?? null);
  }, [page]);

  const go = (query: Record<string, string>) => void router.replace({pathname: router.pathname, query}, undefined, {shallow: true});
  const run = async (work: () => Promise<unknown>) => {
    try {
      await work();
      await mutate();
    } catch (error) {
      toast.error(t(messageOf(error, 'Something went wrong.')));
    }
  };
  const loadMore = async () => {
    if (!cursor) return;
    const next = await fetchItems(scope, cursor);
    setMore(current => [...current, ...next.items]);
    setCursor(next.nextCursor);
  };

  const items = [...(page?.items ?? []), ...more];
  const title = page?.scope.kind === 'feed' ? page.scope.feed?.title : page?.scope.kind === 'collection' ? page.scope.collection?.name : t('All feeds');

  return (
    <div className="grid gap-6 md:grid-cols-[16rem_1fr]" data-testid="feeds-page">
      <aside className="space-y-4" aria-label={t('Feeds')}>
        <Button className="w-full" onClick={() => setAdding(true)} disabled={!!page && page.limits.feeds_count >= page.limits.max_feeds} data-testid="feeds-add"><Plus className="size-4" />{t('Add feed')}</Button>
        {page && <p className="text-xs text-neutral-500" data-testid="feeds-limit">{t('{count} of {total} feeds', {count: page.limits.feeds_count, total: page.limits.max_feeds})}</p>}
        <nav className="space-y-1">
          <button type="button" className={`w-full rounded-md px-2 py-1.5 text-start text-sm ${page?.scope.kind === 'all' ? 'bg-neutral-100 font-medium' : 'hover:bg-neutral-50'}`} onClick={() => go({})}>{t('All feeds')}</button>
          {page?.collections.map(collection => (
            <div key={collection.id} className="group flex items-center">
              <button type="button" className={`min-w-0 flex-1 truncate rounded-md px-2 py-1.5 text-start text-sm ${page.scope.collection?.id === collection.id ? 'bg-neutral-100 font-medium' : 'hover:bg-neutral-50'}`} onClick={() => go({collection: collection.id})}>{collection.name} <span className="text-neutral-400">{collection.feeds_count}</span></button>
              <Button size="icon" variant="ghost" aria-label={t('Delete')} onClick={() => setRemoving({kind: 'collection', id: collection.id, name: collection.name})}><Trash2 className="size-4" /></Button>
            </div>
          ))}
          {collectionName === null ? (
            <Button size="sm" variant="ghost" className="w-full justify-start" onClick={() => setCollectionName('')}><FolderPlus className="size-4" />{t('New collection')}</Button>
          ) : (
            <form className="flex gap-1" onSubmit={event => { event.preventDefault(); const name = collectionName.trim(); if (name) void run(() => createCollection(name)).then(() => setCollectionName(null)); }}>
              <Input autoFocus value={collectionName} maxLength={60} onChange={event => setCollectionName(event.target.value)} aria-label={t('Collection name')} />
              <Button type="submit" size="sm">{t('Save')}</Button>
            </form>
          )}
          {page?.feeds.map(feed => (
            <div key={feed.id} className="group flex items-center">
              <button type="button" className={`flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm ${page.scope.feed?.id === feed.id ? 'bg-neutral-100 font-medium' : 'hover:bg-neutral-50'}`} onClick={() => go({feed: feed.id})}>
                <Rss className="size-3.5 shrink-0 text-neutral-400" aria-hidden="true" /><span className="truncate">{feed.title}</span>
                {feed.last_error && <Badge variant="destructive" title={t(ERRORS[feed.last_error] ?? feed.last_error)}>!</Badge>}
              </button>
              <Button size="icon" variant="ghost" aria-label={t('Delete')} onClick={() => setRemoving({kind: 'feed', id: feed.id, name: feed.title})}><Trash2 className="size-4" /></Button>
            </div>
          ))}
        </nav>
      </aside>

      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold" data-testid="feeds-title">{title}</h2>
          <div className="flex items-center gap-3 text-xs text-neutral-500">
            {page?.last_refreshed_at && <span>{t('Updated {date}', {date: new Date(page.last_refreshed_at).toLocaleString()})}</span>}
            {page?.refreshing && <span className="inline-flex items-center gap-1"><Loader2 className="size-3 animate-spin" />{t('Refreshing')}</span>}
            <Button size="sm" variant="outline" disabled={!page || page.feeds.length === 0} onClick={() => void run(() => refreshFeeds({feed_id: scope.feed, collection_id: scope.collection}))} data-testid="feeds-refresh"><RefreshCw className="size-4" />{t('Refresh')}</Button>
            {page?.scope.kind === 'feed' && page.scope.feed && (
              <Button size="sm" variant="ghost" onClick={() => { const name = window.prompt(t('Rename'), page.scope.feed!.title); if (name !== null) void run(() => updateFeed(page.scope.feed!.id, {custom_title: name})); }}>{t('Rename')}</Button>
            )}
            {page?.scope.kind === 'collection' && page.scope.collection && (
              <Button size="sm" variant="ghost" onClick={() => { const name = window.prompt(t('Rename'), page.scope.collection!.name); if (name?.trim()) void run(() => renameCollection(page.scope.collection!.id, name.trim())); }}>{t('Rename')}</Button>
            )}
          </div>
        </div>
        {isLoading && !page ? (
          <div className="space-y-3">{[0, 1, 2].map(n => <Skeleton key={n} className="h-24 w-full" />)}</div>
        ) : items.length === 0 ? (
          <EmptyState icon={Rss} title={t('No items yet')} description={t('Add a feed and its newest items show up here.')} />
        ) : (
          <>
            <ul className="space-y-3">{items.map(item => <ItemRow key={item.id} item={item} onSaved={() => void mutate()} />)}</ul>
            {cursor && <div className="flex justify-center"><Button variant="outline" onClick={() => void loadMore()} data-testid="feeds-more">{t('Load more')}</Button></div>}
          </>
        )}
      </section>

      <AddFeedDialog open={adding} onOpenChange={setAdding} collectionId={scope.collection ?? null} onAdded={() => void mutate()} />
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={open => !open && setRemoving(null)}
        title={removing?.kind === 'feed' ? t('Delete this feed?') : t('Delete this collection?')}
        description={removing?.kind === 'feed' ? t('Its items are removed. Ideas already saved from it stay.') : t('The feeds in it are kept.')}
        confirmText={t('Delete')} variant="destructive"
        onConfirm={() => {
          const target = removing;
          setRemoving(null);
          if (!target) return;
          void run(() => (target.kind === 'feed' ? deleteFeed(target.id) : deleteCollection(target.id))).then(() => {
            if ((target.kind === 'feed' && scope.feed === target.id) || (target.kind === 'collection' && scope.collection === target.id)) go({});
          });
        }}
      />
    </div>
  );
}
