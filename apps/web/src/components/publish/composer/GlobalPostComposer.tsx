import type {ComposerDataDto, SignatureDto, SocialChannelDto} from '@plunk/types';
import {useRouter} from 'next/router';
import {useCallback, useEffect, useMemo, useState} from 'react';
import {toast} from 'sonner';
import useSWR, {useSWRConfig} from 'swr';

import {useActiveWorkspace} from '../../../lib/contexts/ActiveWorkspaceProvider';
import {useConfig} from '../../../lib/hooks/useConfig';
import {useSocialChannels} from '../../../lib/hooks/useSocialChannels';
import {useUser} from '../../../lib/hooks/useUser';
import type {LinkCard} from '../../../lib/composer/linkCard';
import type {ComposerAccount, PostComposition} from '../../../lib/composer/types';
import {useTranslation} from '../../../lib/i18n';
import {network} from '../../../lib/network';
import {closePostComposer, openPostComposer, usePostComposerRequest} from './composerStore';
import {composerSlots} from './composerSlots';
import {PostComposerDialog, type ComposerSlots} from './PostComposerDialog';

/** The composer's channel list: the connected channels the composer bundle knows, in the workspace order, with their zone, posting times and limits. */
export function composerAccounts(channels: SocialChannelDto[], bundle: ComposerDataDto['composer'] | undefined): ComposerAccount[] {
  if (!bundle) return [];
  return channels
    .filter(channel => channel.status !== 'DISCONNECTED' && bundle.accounts[channel.id])
    .sort((a, b) => a.position - b.position)
    .map(channel => {
      const data = bundle.accounts[channel.id]!;
      const name = channel.displayName ?? channel.username ?? '';
      return {
        id: channel.id,
        platform: channel.platform,
        display_name: name,
        username: channel.username ?? '',
        display_label: name,
        handle_label: channel.username ? `@${channel.username}` : name,
        avatar_url: channel.avatarUrl,
        has_posting_schedule: data.hasPostingSchedule,
        timezone: data.timezone,
        posting_schedule: data.postingSchedule,
        live: data.live,
        meta_login: channel.platform === 'INSTAGRAM' ? (channel.metaLogin === 'UNIFIED' ? 'FACEBOOK' : 'INSTAGRAM') : null,
        max_content_length: data.platformConfig.maxContentLength,
        max_hashtags: data.platformConfig.maxHashtags,
        content_types: data.platformConfig.contentTypes,
        missing_permissions: data.platformConfig.missingPermissions,
      } satisfies ComposerAccount;
    });
}

/**
 * The composer of the app (TryPost `GlobalPostComposer`): opened by the New post button, `?compose=1` or `openPostComposer()`,
 * it loads the channels, labels and signatures once, saves through `POST workspaces/:id/posts` and stays on the page it was
 * opened from. `?compose=1` is taken off the address as soon as it opens the dialog.
 */
export function GlobalPostComposer({slots}: {slots?: ComposerSlots}) {
  const {t} = useTranslation();
  const router = useRouter();
  const request = usePostComposerRequest();
  const {activeWorkspace} = useActiveWorkspace();
  const workspaceId = activeWorkspace?.id;
  const {data: user} = useUser();
  const {data: config} = useConfig();
  const {mutate} = useSWRConfig();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);

  // `?compose=1` opens the composer and leaves the rest of the address as it was.
  const composeParam = router.isReady && router.query.compose === '1';
  useEffect(() => {
    if (!composeParam) return;
    openPostComposer();
    const {compose: _compose, ...rest} = router.query;
    void router.replace({pathname: router.pathname, query: rest}, undefined, {shallow: true});
  }, [composeParam]); // eslint-disable-line react-hooks/exhaustive-deps

  const open = request !== null;
  const {channels} = useSocialChannels(open && workspaceId ? workspaceId : '');
  const composerKey = open && workspaceId ? `/workspaces/${workspaceId}/composer` : null;
  const {data: composerData, error: loadError, mutate: reload, isValidating} = useSWR<{success: true; data: ComposerDataDto}>(composerKey, {revalidateOnFocus: false, revalidateOnMount: true});
  const bundle = composerData?.data.composer;
  const accounts = useMemo(() => composerAccounts(channels, bundle), [channels, bundle]);
  const signatures: SignatureDto[] = bundle?.signatures ?? [];

  const fetchTakenSlots = useCallback(
    async (channelId: string, from: string, to: string) => {
      const response = await network.fetch<{success: true; data: {takenSlots: string[]}}>('GET', `/workspaces/${workspaceId}/composer/channels/${encodeURIComponent(channelId)}/taken-slots?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
      return response.data.takenSlots;
    },
    [workspaceId],
  );

  const fetchLinkCard = useCallback(async (url: string) => (await network.fetch<{success: true; data: LinkCard | null}>('POST', `/workspaces/${workspaceId}/posts/link-preview`, {url} as never)).data, [workspaceId]);
  const allSlots = useMemo(() => slots ?? composerSlots({fetchLinkCard}), [slots, fetchLinkCard]);

  // The dialog starts from the channels it is given (the ones asked for are selected when it opens), so it waits for the fresh data of the workspace.
  if (!open || !workspaceId) return null;
  if (!loadError && (!bundle || isValidating)) return null;

  const onSubmit = async (composition: PostComposition, createAnother: boolean, onSaved: () => void) => {
    setSaving(true);
    setError(null);
    try {
      await network.fetch('POST', `/workspaces/${workspaceId}/posts`, composition as never);
      onSaved();
      if (composition.queue) {
        const count = composition.destinations.length;
        toast.success(count === 1 ? t('Your post was added to the queue.') : t('Your {count} posts were added to the queue.', {count}));
      }
      void mutate(key => typeof key === 'string' && key.startsWith(`/workspaces/${workspaceId}/publish`));
      if (createAnother) setGeneration(value => value + 1);
      else closePostComposer();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t('Something went wrong!'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PostComposerDialog
      key={`${request.id}-${generation}`}
      open
      onOpenChange={next => !next && closePostComposer()}
      workspaceId={workspaceId}
      userId={user?.id}
      socialAccounts={accounts}
      labels={bundle?.labels ?? []}
      signatures={signatures}
      // "Create another" starts from nothing: what the request asked for belonged to the post just saved.
      openAssistant={generation === 0 && request.assistant}
      initialDate={generation === 0 ? request.date : null}
      initialAccountIds={generation === 0 ? request.socialAccountIds : undefined}
      initialQueueSlot={generation === 0 ? request.queueSlot : null}
      initialDraft={generation === 0 ? request.draft : null}
      aiEnabled={config?.features.ai?.enabled === true}
      userTimezone={Intl.DateTimeFormat().resolvedOptions().timeZone}
      canManageAccounts
      submitting={saving}
      error={error}
      loadFailed={Boolean(loadError)}
      onRetryLoad={() => void reload()}
      onConnectChannel={() => {
        closePostComposer();
        void router.push('/settings?tab=social');
      }}
      fetchTakenSlots={fetchTakenSlots}
      onSubmit={(composition, createAnother, onSaved) => void onSubmit(composition, createAnother, onSaved)}
      onLinkFacebook={account => {
        closePostComposer();
        void router.push(`/settings?tab=social&channel=${encodeURIComponent(account.id)}&link=facebook`);
      }}
      slots={allSlots}
    />
  );
}
