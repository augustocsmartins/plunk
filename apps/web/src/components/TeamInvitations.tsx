import {zodResolver} from '@hookform/resolvers/zod';
import {MembershipSchemas} from '@plunk/shared';
import type {WorkspaceInvitationPage, WorkspaceInvitationSummary} from '@plunk/types';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
  IconSpinner,
  Input,
  Select,
  SelectContent,
  SelectItemWithDescription,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@plunk/ui';
import {Copy, Link2, Link2Off} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {useForm} from 'react-hook-form';
import {toast} from 'sonner';
import useSWRInfinite from 'swr/infinite';
import type {z} from 'zod';

import {getIntlLocale, t} from '../lib/i18n';
import {copyInvitationLink} from '../lib/invitationLink';
import {network} from '../lib/network';

type InviteForm = z.infer<typeof MembershipSchemas.invite>;
type InvitationsResponse = {success: boolean; data: WorkspaceInvitationPage};

function InvitationLink({url, showLink = false}: {url: string; showLink?: boolean}) {
  const [manualCopy, setManualCopy] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (manualCopy) {
      input.current?.focus();
      input.current?.select();
    }
  }, [manualCopy]);

  async function copy() {
    if (await copyInvitationLink(url)) {
      setManualCopy(false);
      toast.success(t('Invitation link copied'));
    } else if (manualCopy) {
      input.current?.focus();
      input.current?.select();
    } else {
      setManualCopy(true);
    }
  }

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2">
        {(showLink || manualCopy) && (
          <Input
            ref={input}
            readOnly
            value={url}
            aria-label={t('Invitation link')}
            className={showLink ? 'min-w-0' : 'w-40'}
          />
        )}
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()}>
          <Copy className="h-4 w-4" />
          {t('Copy link')}
        </Button>
      </div>
      {manualCopy && (
        <p role="status" className="text-xs text-neutral-500">
          {t('Copy the selected link manually.')}
        </p>
      )}
    </div>
  );
}

export function TeamInvitations({workspaceId}: {workspaceId: string}) {
  const path = `/workspaces/${workspaceId}/invitations`;
  const {data: pages, error, isLoading, isValidating, mutate, setSize, size} = useSWRInfinite<InvitationsResponse>(
    (index, previous: InvitationsResponse | null) => {
      if (index === 0) return `${path}?limit=20`;
      if (!previous?.data.hasMore || !previous.data.cursor) return null;
      return `${path}?limit=20&cursor=${encodeURIComponent(previous.data.cursor)}`;
    },
  );
  const invitations = pages?.flatMap(page => page.data.invitations) ?? [];
  const lastPage = pages?.[pages.length - 1]?.data;
  const [created, setCreated] = useState<WorkspaceInvitationSummary | null>(null);
  const [toRevoke, setToRevoke] = useState<WorkspaceInvitationSummary | null>(null);
  const form = useForm<InviteForm>({
    resolver: zodResolver(MembershipSchemas.invite),
    defaultValues: {email: '', role: 'MEMBER'},
  });

  async function createInvitation(values: InviteForm) {
    try {
      const {data} = await network.fetch<
        {success: boolean; data: WorkspaceInvitationSummary},
        typeof MembershipSchemas.invite
      >(
        'POST',
        path,
        values,
      );
      setCreated(data);
      form.reset();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Couldn’t create the invitation. Try again.'));
      return;
    }

    await mutate();
  }

  async function revokeInvitation() {
    if (!toRevoke) return;

    try {
      await network.fetch('DELETE', `${path}/${toRevoke.id}`);
      setCreated(current => current?.id === toRevoke.id ? null : current);
      toast.success(t('Invitation revoked'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('Couldn’t revoke the invitation. Try again.'));
    }

    await mutate();
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('Invite by link')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-6">
        <Form {...form}>
          <form
            onSubmit={form.handleSubmit(createInvitation)}
            className="grid items-start gap-3 sm:grid-cols-[1fr_160px_auto]"
          >
            <FormField
              control={form.control}
              name="email"
              render={({field}) => (
                <FormItem>
                  <FormLabel>{t('Email address')}</FormLabel>
                  <FormControl>
                    <Input type="email" placeholder="user@example.com" {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <FormField
              control={form.control}
              name="role"
              render={({field}) => (
                <FormItem>
                  <FormLabel>{t('Role')}</FormLabel>
                  <Select value={field.value} onValueChange={field.onChange}>
                    <FormControl>
                      <SelectTrigger className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                    </FormControl>
                    <SelectContent>
                      <SelectItemWithDescription
                        value="MEMBER"
                        title={t('Member')}
                        description={t('Can view and use the workspace')}
                      />
                      <SelectItemWithDescription
                        value="ADMIN"
                        title={t('Admin')}
                        description={t('Can manage settings and members')}
                      />
                    </SelectContent>
                  </Select>
                  <FormMessage />
                </FormItem>
              )}
            />
            <Button type="submit" className="sm:mt-6" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? <IconSpinner size="sm" /> : <Link2 className="h-4 w-4" />}
              {t('Create invitation link')}
            </Button>
          </form>
        </Form>

        {created && (
          <div className="space-y-2 rounded-lg border border-neutral-200 bg-neutral-50 p-3">
            <p role="status" className="text-sm font-medium">
              {t('Invitation link for {email}', {email: created.email})}
            </p>
            <InvitationLink key={created.inviteUrl} url={created.inviteUrl} showLink />
          </div>
        )}

        <div className="border-t border-neutral-200 pt-4">
          <h3 className="text-sm font-medium">{t('Pending invitations')}</h3>
          {error && (
            <div className="flex items-center gap-3 pt-4">
              <p role="alert" className="text-sm text-red-600">
                {t('Couldn’t load invitations. Try again.')}
              </p>
              <Button type="button" size="sm" variant="outline" disabled={isValidating} onClick={() => void mutate()}>
                {t('Try again')}
              </Button>
            </div>
          )}
          {isLoading ? (
            <div className="flex justify-center py-8">
              <IconSpinner />
            </div>
          ) : !invitations.length && !error ? (
            <p className="py-8 text-center text-sm text-neutral-500">{t('No pending invitations')}</p>
          ) : !error && (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('Email')}</TableHead>
                  <TableHead>{t('Role')}</TableHead>
                  <TableHead>{t('Expires')}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t('Actions')}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {invitations.map(invitation => (
                  <TableRow key={invitation.id}>
                    <TableCell>{invitation.email}</TableCell>
                    <TableCell>
                      <Badge variant={invitation.role === 'ADMIN' ? 'secondary' : 'outline'}>
                        {invitation.role === 'ADMIN' ? t('Admin') : t('Member')}
                      </Badge>
                    </TableCell>
                    <TableCell>{new Date(invitation.expiresAt).toLocaleDateString(getIntlLocale())}</TableCell>
                    <TableCell>
                      <div className="flex items-start justify-end gap-2">
                        <InvitationLink key={invitation.inviteUrl} url={invitation.inviteUrl} />
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={form.formState.isSubmitting}
                          onClick={() => setToRevoke(invitation)}
                        >
                          {t('Revoke')}
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {!error && lastPage?.hasMore && lastPage.cursor && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mt-4"
              disabled={isValidating}
              onClick={() => void setSize(size + 1)}
            >
              {t('Load more')}
            </Button>
          )}
        </div>
      </CardContent>
      <ConfirmDialog
        open={!!toRevoke}
        onOpenChange={open => !open && setToRevoke(null)}
        onConfirm={revokeInvitation}
        title={t('Revoke the invitation for {email}?', {email: toRevoke?.email})}
        description={t('The invitation link will stop working immediately.')}
        icon={Link2Off}
        confirmText={t('Revoke invitation')}
        loadingText={t('Revoking…')}
        variant="destructive"
      />
    </Card>
  );
}
