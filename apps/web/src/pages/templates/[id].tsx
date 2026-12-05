import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  IconSpinner,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,

  SelectTrigger,
  SelectValue,
  StickySaveBar,
} from '@plunk/ui';
import type {Template} from '@plunk/db';
import {DashboardLayout} from '../../components/DashboardLayout';
import {EmailSettings} from '../../components/EmailSettings';
import {TrackingOverrideSelect} from '../../components/TrackingOverrideSelect';
import {EmailEditor} from '../../components/EmailEditor';
import {network} from '../../lib/network';
import {useChangeTracking} from '../../lib/hooks/useChangeTracking';
import {ArrowLeft, Save, Send, Trash2, TriangleAlert} from 'lucide-react';
import Link from 'next/link';
import {NextSeo} from 'next-seo';
import {useRouter} from 'next/router';
import {useEffect, useMemo, useState} from 'react';
import {toast} from 'sonner';
import useSWR from 'swr';
import {TemplateSchemas, detectUnsubscribeSignal} from '@plunk/shared';
import {EmailAiTools} from '../../components/EmailAiTools';
import {useActiveWorkspace} from '../../lib/contexts/ActiveWorkspaceProvider';
import {t} from '../../lib/i18n';

export default function TemplateEditorPage() {
  const router = useRouter();
  const {id} = router.query;
  const {activeWorkspace} = useActiveWorkspace();

  const {data: template, mutate} = useSWR<Template>(id ? `/templates/${id}` : null, {
    revalidateOnFocus: false,
  });

  const [editedTemplate, setEditedTemplate] = useState<Partial<Template>>({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [htmlMode, setHtmlMode] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [isTestEmailDialogOpen, setIsTestEmailDialogOpen] = useState(false);
  const [testEmailAddress, setTestEmailAddress] = useState('');
  const [sendingTestEmail, setSendingTestEmail] = useState(false);

  // Fetch workspace members for test email recipient selection
  const {data: workspaceMembers} = useSWR<{data: Array<{userId: string; email: string; role: string}>}>(
    template?.workspaceId ? `/workspaces/${template.workspaceId}/members` : null,
    {revalidateOnFocus: false},
  );

  // Initialize edit fields when template loads
  useEffect(() => {
    if (template && Object.keys(editedTemplate).length === 0) {
      setEditedTemplate({
        name: template.name,
        description: template.description || '',
        subject: template.subject,
        body: template.body,
        from: template.from,
        fromName: template.fromName || '',
        replyTo: template.replyTo || '',
        type: template.type,
        tracking: template.tracking,
      });
    }
  }, [template, editedTemplate]);

  const hasChanges = useMemo(() => {
    if (!template || Object.keys(editedTemplate).length === 0) return false;
    return (
      editedTemplate.name !== template.name ||
      (editedTemplate.description || '') !== (template.description || '') ||
      editedTemplate.subject !== template.subject ||
      editedTemplate.body !== template.body ||
      editedTemplate.from !== template.from ||
      (editedTemplate.fromName || '') !== (template.fromName || '') ||
      (editedTemplate.replyTo || '') !== (template.replyTo || '') ||
      editedTemplate.type !== template.type ||
      (editedTemplate.tracking ?? null) !== template.tracking
    );
  }, [editedTemplate, template]);

  // Warn before leaving page with unsaved changes
  useChangeTracking(hasChanges);

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setIsSubmitting(true);

    try {
      await network.fetch<Template, typeof TemplateSchemas.update>('PATCH', `/templates/${id}`, {
        name: editedTemplate.name,
        description: editedTemplate.description || undefined,
        subject: editedTemplate.subject,
        body: editedTemplate.body,
        from: editedTemplate.from,
        fromName: editedTemplate.fromName || null,
        replyTo: editedTemplate.replyTo || null,
        type: editedTemplate.type,
        tracking: editedTemplate.tracking ?? null,
      });

      // Silent save - no toast notification
      void mutate();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Couldn’t save the template. Try again.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleSendTestEmail = async () => {
    if (!testEmailAddress) return;
    setSendingTestEmail(true);
    try {
      // Send what is in the editor right now, so no save is required first.
      await network.fetch<unknown, never>('POST', `/templates/${id}/test`, {
        email: testEmailAddress,
        subject: editedTemplate.subject,
        body: editedTemplate.body,
        from: editedTemplate.from,
        fromName: editedTemplate.fromName || null,
        replyTo: editedTemplate.replyTo || null,
      } as Record<string, unknown> as never);
      toast.success(t('Test email sent to {testEmailAddress}', {testEmailAddress: testEmailAddress}));
      setIsTestEmailDialogOpen(false);
      setTestEmailAddress('');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Failed to send test email'));
    } finally {
      setSendingTestEmail(false);
    }
  };

  const handleDelete = async () => {
    try {
      await network.fetch('DELETE', `/templates/${id}`);
      toast.success(t('Template deleted'));
      void router.push('/templates');
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t('Couldn’t delete the template. Try again.'));
    }
  };

  if (!template || Object.keys(editedTemplate).length === 0) {
    return (
      <DashboardLayout>
        <div className="flex items-center justify-center min-h-[400px]">
          <IconSpinner />
        </div>
      </DashboardLayout>
    );
  }

  return (
    <DashboardLayout>
      <NextSeo title={template.name} />
      <div className={`space-y-6 ${hasChanges ? 'pb-32' : ''}`}>
        {/* Header */}
        <div className="flex items-center gap-3 sm:gap-4">
          <Button asChild variant="ghost" size="sm">
            <Link href="/templates"><ArrowLeft className="h-4 w-4" /></Link>
          </Button>
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl sm:text-3xl font-bold text-neutral-900">{t('Edit template')}</h1>
            <p className="text-neutral-500 mt-1 text-sm sm:text-base">
              {isSubmitting
                ? t('Saving…')
                : hasChanges
                  ? <span className="text-amber-600">{t('Unsaved changes')}</span>
                  : t('All changes saved')}
            </p>
          </div>
        </div>

        <form onSubmit={handleSave} className="space-y-6">
          {/* Row 1: Basic Info + Template Type */}
          <div className="grid gap-6 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>{t('Basic information')}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="name">{t('Template name')}{' '}<span className="text-red-500">*</span></Label>
                  <Input
                    id="name"
                    type="text"
                    value={editedTemplate.name || ''}
                    onChange={e => setEditedTemplate({...editedTemplate, name: e.target.value})}
                    required
                    placeholder={t('e.g., Welcome email')}
                  />
                </div>

                <div className="space-y-2">
                  <Label htmlFor="description">{t('Description')}</Label>
                  <Input
                    id="description"
                    type="text"
                    value={editedTemplate.description || ''}
                    onChange={e => setEditedTemplate({...editedTemplate, description: e.target.value})}
                    placeholder={t('e.g., Sent to new subscribers')}
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle>{t('Template type')}</CardTitle>
                <CardDescription>{t('Transactional templates skip the subscription check and the footer.')}</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex flex-col gap-2">
                  {([
                    {value: 'MARKETING', label: t('Marketing'), description: t('Subscribed contacts, includes unsubscribe link')},
                    {value: 'TRANSACTIONAL', label: t('Transactional'), description: t('All contacts, no subscription check or footer')},
                    {value: 'HEADLESS', label: t('Headless'), description: t('Subscribed contacts, no Plunk footer')},
                  ] as const).map(({value, label, description}) => (
                    <button
                      key={value}
                      type="button"
                      onClick={() => setEditedTemplate({...editedTemplate, type: value})}
                      className={`flex items-center justify-between w-full min-h-[44px] px-4 py-3 rounded-lg border-2 text-left transition-colors ${
                        editedTemplate.type === value
                          ? 'border-neutral-900 bg-neutral-50'
                          : 'border-neutral-200 hover:border-neutral-300'
                      }`}
                    >
                      <span className="font-medium text-sm text-neutral-900 shrink-0">{label}</span>
                      <span className="text-xs text-neutral-500 ml-4 text-right">{description}</span>
                    </button>
                  ))}
                </div>
                {editedTemplate.type === 'HEADLESS' && !detectUnsubscribeSignal(editedTemplate.body ?? '') && (
                  <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 overflow-hidden">
                    <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-100/60 px-3 py-2">
                      <TriangleAlert className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                      <p className="text-xs font-semibold text-amber-900">{t('No unsubscribe link detected')}</p>
                    </div>
                    <div className="px-3 py-2.5 space-y-2">
                      <p className="text-xs text-amber-800 leading-relaxed">
                        {t('You are responsible for providing recipients a way to opt out. Use the Plunk variables below to build your own footer.')}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        <code className="inline-flex items-center rounded bg-amber-100 border border-amber-200 px-1.5 py-0.5 font-mono text-[11px] text-amber-900">
                          {'{{unsubscribeUrl}}'}
                        </code>
                        <code className="inline-flex items-center rounded bg-amber-100 border border-amber-200 px-1.5 py-0.5 font-mono text-[11px] text-amber-900">
                          {'{{manageUrl}}'}
                        </code>
                      </div>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Email Settings */}
          <Card>
            <CardHeader>
              <CardTitle>{t('Email settings')}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="subject">{t('Subject line')}{' '}<span className="text-red-500">*</span></Label>
                <Input
                  id="subject"
                  type="text"
                  value={editedTemplate.subject || ''}
                  onChange={e => setEditedTemplate({...editedTemplate, subject: e.target.value})}
                  required
                  placeholder={t('e.g., Welcome to Acme')}
                />
                <EmailAiTools name={editedTemplate.name || ''} subject={editedTemplate.subject || ''} body={editedTemplate.body || ''} htmlMode={htmlMode}
                  onSubject={subject => setEditedTemplate({...editedTemplate, subject})}
                  onBody={body => setEditedTemplate({...editedTemplate, body})} />
                <p className="text-xs text-neutral-500">{t('Use')}{' '}{'{{variableName}}'} {t('for dynamic content')}</p>
              </div>

              <EmailSettings
                from={editedTemplate.from || ''}
                fromName={editedTemplate.fromName || ''}
                replyTo={editedTemplate.replyTo || ''}
                onFromChange={value => setEditedTemplate({...editedTemplate, from: value})}
                onFromNameChange={value => setEditedTemplate({...editedTemplate, fromName: value})}
                onReplyToChange={value => setEditedTemplate({...editedTemplate, replyTo: value})}
                fromNamePlaceholder={activeWorkspace?.name || t('Your Company')}
              />

              <TrackingOverrideSelect
                value={editedTemplate.tracking ?? null}
                onChange={tracking => setEditedTemplate({...editedTemplate, tracking})}
                appliesTo="template"
              />
            </CardContent>
          </Card>

          {/* Email Body */}
          <Card className="overflow-visible">
            <CardHeader>
              <CardTitle>{t('Email body')}</CardTitle>
            </CardHeader>
            <CardContent>
              <EmailEditor
                value={editedTemplate.body || ''}
                onChange={body => setEditedTemplate({...editedTemplate, body})}
                onModeChange={mode => setHtmlMode(mode === 'html')}
              />
            </CardContent>
          </Card>

          {/* Actions */}
          <div className="flex justify-between gap-3">
            <Button
              type="button"
              variant="destructive"
              onClick={() => setShowDeleteDialog(true)}
            >
              <Trash2 className="h-4 w-4" />
              {t('Delete template')}
            </Button>
            <div className="flex gap-3">
              <Button
                type="button"
                variant="outline"
                onClick={() => setIsTestEmailDialogOpen(true)}
              >
                <Send className="h-4 w-4" />
                <span className="hidden sm:inline">{t('Send Test')}</span>
              </Button>
              <Button type="submit" disabled={!hasChanges || isSubmitting}>
                <Save className="h-4 w-4" />
                {isSubmitting ? t('Saving...') : t('Save Changes')}
              </Button>
            </div>
          </div>
        </form>
      </div>

      {/* Sticky Save Bar */}
      <StickySaveBar status={isSubmitting ? 'saving' : hasChanges ? 'dirty' : 'idle'} onSave={handleSave} />

      {/* Send Test Email Dialog */}
      <Dialog open={isTestEmailDialogOpen} onOpenChange={setIsTestEmailDialogOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('Send Test Email')}</DialogTitle>
            <DialogDescription>
              {t('Send a test version of this template to a workspace member to verify how it looks. The test email will be prefixed with [TEST] in the subject line.')}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-4">
            <div>
              <Label htmlFor="testEmail">{t('Workspace Member')}</Label>
              <Select value={testEmailAddress} onValueChange={setTestEmailAddress}>
                <SelectTrigger id="testEmail" className="mt-2">
                  <SelectValue placeholder={t('Select a workspace member...')} />
                </SelectTrigger>
                <SelectContent>
                  {workspaceMembers?.data.map(member => (
                    <SelectItem key={member.userId} value={member.email}>
                      {member.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-neutral-500 mt-2">
                {t('For security reasons, test emails can only be sent to workspace members.')}
              </p>
              <p className="text-xs text-neutral-500 mt-1">
                {t('Note: Variables will not be replaced in test emails. The email will be sent exactly as designed.')}
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setIsTestEmailDialogOpen(false);
                setTestEmailAddress('');
              }}
            >
              {t('Cancel')}
            </Button>
            <Button type="button" onClick={handleSendTestEmail} disabled={sendingTestEmail || !testEmailAddress}>
              {sendingTestEmail ? t('Sending...') : t('Send Test Email')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete Template Confirmation */}
      <ConfirmDialog
        open={showDeleteDialog}
        onOpenChange={setShowDeleteDialog}
        onConfirm={handleDelete}
        title={t('Delete {name}?', {name: template.name})}
        description={t('Campaigns already sent with it are unaffected. This can\'t be undone.')}
        confirmText={t('Delete template')}
        variant="destructive"
      />
    </DashboardLayout>
  );
}
