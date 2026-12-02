import {TEMPLATE_BODY_MAX, TEMPLATE_DESCRIPTION_MAX, TEMPLATE_EMOJI_MAX, TEMPLATE_TITLE_MAX, validateTemplateInput} from '@plunk/shared';
import type {LibraryTemplateDto, PostTemplateDto, TemplateVisibility} from '@plunk/types';
import {Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, Textarea} from '@plunk/ui';
import {Check, Copy, LayoutGrid, Loader2, Send, User} from 'lucide-react';
import {useEffect, useState} from 'react';

import {useTranslation} from '../../../lib/i18n';
import {MAX_RECENT_EMOJIS, readRecentEmojis, rememberEmoji, type TemplateForm} from '../../../lib/templates/templatesApi';
import {fieldErrors} from '../../../lib/ruleMessages';

const COMMON_EMOJIS = ['💡', '🚀', '📣', '🎉', '✨', '🔥', '📝', '❓', '🌱', '🎯', '📈', '🛍️', '⭐', '❤️', '🤝', '📅', '🎁', '🧠', '📸', '🎬', '🏆', '⏰', '✅', '📌'];

/** Visibility with its icon: a person for "Only me", the channels grid for "My team" (TryPost `TemplateEditorDialog`). */
function VisibilityLabel({value}: {value: TemplateVisibility}) {
  const {t} = useTranslation();
  return value === 'team' ? <span className="inline-flex items-center gap-2" data-testid="template-visibility-icon-team"><LayoutGrid className="size-4" />{t('My team')}</span> : <span className="inline-flex items-center gap-2" data-testid="template-visibility-icon-personal"><User className="size-4" />{t('Only me')}</span>;
}

/** The emoji of a template: a field, the ones used before in this browser (most recent first) and a small set to pick from. */
function EmojiField({value, onChange}: {value: string; onChange: (emoji: string) => void}) {
  const {t} = useTranslation();
  const [recents, setRecents] = useState<string[]>([]);
  useEffect(() => setRecents(readRecentEmojis()), []);
  const pick = (emoji: string) => {
    setRecents(rememberEmoji(emoji));
    onChange(emoji);
  };
  return (
    <div className="space-y-2" data-testid="template-emoji-field">
      <Input value={value} maxLength={TEMPLATE_EMOJI_MAX} onChange={event => onChange(event.target.value)} aria-label={t('Choose an emoji')} data-testid="template-emoji-input" className="w-24 text-center text-xl" />
      {recents.length > 0 && (
        <div className="flex flex-wrap gap-1" role="group" aria-label={t('Recent')} data-testid="template-emoji-recents">
          {recents.slice(0, MAX_RECENT_EMOJIS).map(emoji => <button key={emoji} type="button" className="rounded p-1 text-xl hover:bg-neutral-100" data-testid={`template-emoji-recent-${emoji}`} onClick={() => pick(emoji)}>{emoji}</button>)}
        </div>
      )}
      <div className="flex flex-wrap gap-1" role="group" aria-label={t('Choose an emoji')}>
        {COMMON_EMOJIS.map(emoji => <button key={emoji} type="button" className="rounded p-1 text-xl hover:bg-neutral-100" data-testid={`template-emoji-pick-${emoji}`} onClick={() => pick(emoji)}>{emoji}</button>)}
      </div>
    </div>
  );
}

/** New or edit template (TryPost `TemplateEditorDialog`): emoji, title, description, text and who sees it. Only the creator changes the visibility of a team template. Cancel comes before the primary action. */
export function TemplateEditorDialog({template, defaultVisibility, onClose, onSave}: {template: PostTemplateDto | null; defaultVisibility: TemplateVisibility; onClose: () => void; onSave: (form: TemplateForm) => Promise<void>}) {
  const {t} = useTranslation();
  const [emoji, setEmoji] = useState(template?.emoji ?? '');
  const [title, setTitle] = useState(template?.title ?? '');
  const [description, setDescription] = useState(template?.description ?? '');
  const [body, setBody] = useState(template?.body ?? '');
  const [visibility, setVisibility] = useState<TemplateVisibility>(template?.visibility ?? defaultVisibility);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const ownerOnly = template !== null && !template.canChangeVisibility;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const checked = validateTemplateInput({emoji, title, description, body, visibility}, false);
    if (!checked.ok) return setErrors(fieldErrors(checked.errors));
    setErrors({});
    setSaving(true);
    try {
      await onSave({emoji: checked.value.emoji ?? null, title: checked.value.title!, description: checked.value.description ?? null, body: checked.value.body!, visibility: checked.value.visibility!});
    } catch (failure) {
      const list = (failure as {errors?: Array<{field: string; message: string}>}).errors;
      setErrors(list?.length ? Object.fromEntries(list.map(entry => [entry.field, entry.message])) : {title: failure instanceof Error ? failure.message : t('Something went wrong. Try again.')});
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl" data-testid="template-editor">
        <DialogHeader>
          <DialogTitle>{template ? t('Edit template') : t('New template')}</DialogTitle>
          <DialogDescription className="sr-only">{t('Reusable starting points for your posts.')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={event => void submit(event)} className="space-y-4">
          <EmojiField value={emoji} onChange={setEmoji} />
          <div className="space-y-1.5">
            <Label htmlFor="template-title">{t('Title')}</Label>
            <Input id="template-title" value={title} maxLength={TEMPLATE_TITLE_MAX} onChange={event => setTitle(event.target.value)} placeholder={t('e.g. Weekly tip')} data-testid="template-title" />
            {errors.title && <p className="text-sm text-red-600" role="alert" data-testid="template-error-title">{errors.title}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="template-description">{t('Description')}</Label>
            <Input id="template-description" value={description} maxLength={TEMPLATE_DESCRIPTION_MAX} onChange={event => setDescription(event.target.value)} placeholder={t('A line for your future self about when to use this template.')} data-testid="template-description" />
            {errors.description && <p className="text-sm text-red-600" role="alert">{errors.description}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="template-body">{t('Body')}</Label>
            <Textarea id="template-body" rows={6} value={body} maxLength={TEMPLATE_BODY_MAX} onChange={event => setBody(event.target.value)} placeholder={t('The content that will be inserted into the composer.')} data-testid="template-body" />
            {errors.body && <p className="text-sm text-red-600" role="alert" data-testid="template-error-body">{errors.body}</p>}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="template-visibility">{t('Visibility')}</Label>
            <Select value={visibility} onValueChange={value => setVisibility(value as TemplateVisibility)} disabled={ownerOnly}>
              <SelectTrigger id="template-visibility" data-testid="template-visibility"><SelectValue><VisibilityLabel value={visibility} /></SelectValue></SelectTrigger>
              <SelectContent>
                <SelectItem value="personal"><VisibilityLabel value="personal" /></SelectItem>
                <SelectItem value="team"><VisibilityLabel value="team" /></SelectItem>
              </SelectContent>
            </Select>
            {ownerOnly && <p className="text-xs text-neutral-500" data-testid="template-visibility-hint">{t('Only the creator can change this.')}</p>}
            {errors.visibility && <p className="text-sm text-red-600" role="alert" data-testid="template-error-visibility">{errors.visibility}</p>}
          </div>
          {errors.emoji && <p className="text-sm text-red-600" role="alert">{errors.emoji}</p>}
          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" data-testid="template-editor-cancel" onClick={onClose}>{t('Cancel')}</Button>
            <Button type="submit" disabled={saving} data-testid="template-editor-save">{saving && <Loader2 className="size-4 animate-spin" />}{template ? t('Save') : t('Create template')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Where the copy of a template goes (TryPost "Duplicate “:title”": "Save the copy to"). */
export function DuplicateTemplateDialog({title, onClose, onConfirm}: {title: string; onClose: () => void; onConfirm: (visibility: TemplateVisibility) => Promise<void>}) {
  const {t} = useTranslation();
  const [visibility, setVisibility] = useState<TemplateVisibility>('personal');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="template-duplicate-dialog">
        <DialogHeader>
          <DialogTitle>{t('Duplicate “{title}”', {title})}</DialogTitle>
          <DialogDescription className="sr-only">{t('Save the copy to')}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5">
          <Label htmlFor="template-duplicate-target">{t('Save the copy to')}</Label>
          <Select value={visibility} onValueChange={value => setVisibility(value as TemplateVisibility)}>
            <SelectTrigger id="template-duplicate-target" data-testid="template-duplicate-target"><SelectValue><VisibilityLabel value={visibility} /></SelectValue></SelectTrigger>
            <SelectContent>
              <SelectItem value="personal"><VisibilityLabel value="personal" /></SelectItem>
              <SelectItem value="team"><VisibilityLabel value="team" /></SelectItem>
            </SelectContent>
          </Select>
        </div>
        {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" data-testid="template-duplicate-cancel" onClick={onClose}>{t('Cancel')}</Button>
          <Button type="button" disabled={saving} data-testid="template-duplicate-confirm" onClick={() => {
            setSaving(true);
            setError('');
            onConfirm(visibility).catch(failure => setError(failure instanceof Error ? failure.message : t('Something went wrong. Try again.'))).finally(() => setSaving(false));
          }}>{saving && <Loader2 className="size-4 animate-spin" />}{t('Duplicate')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A template opened in place: its text, "Copy template", "Use template" (opens the composer with it) and, for a template of the workspace the author. */
export function TemplateDetailDialog({template, onClose, onUse, onDuplicate, onEdit}: {template: LibraryTemplateDto | PostTemplateDto; onClose: () => void; onUse: (body: string) => void; onDuplicate: () => void; onEdit?: () => void}) {
  const {t} = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(template.body);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Dialog open onOpenChange={open => !open && onClose()}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-xl" data-testid="template-detail">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2"><span aria-hidden="true" className="text-2xl">{template.emoji || '📝'}</span><span data-testid="template-detail-title">{template.title}</span></DialogTitle>
          <DialogDescription data-testid="template-detail-description">{template.description}</DialogDescription>
        </DialogHeader>
        <pre className="whitespace-pre-wrap rounded-lg bg-neutral-50 p-4 font-sans text-sm" data-testid="template-detail-body">{template.body}</pre>
        <DialogFooter className="flex-wrap gap-2 sm:gap-2">
          <Button type="button" variant="outline" data-testid="template-detail-copy" onClick={() => void copy()}>{copied ? <Check className="size-4" /> : <Copy className="size-4" />}{copied ? t('Copied') : t('Copy template')}</Button>
          {onEdit && <Button type="button" variant="outline" data-testid="template-detail-edit" onClick={onEdit}>{t('Edit')}</Button>}
          <Button type="button" variant="outline" data-testid="template-detail-duplicate" onClick={onDuplicate}>{t('Duplicate')}</Button>
          <Button type="button" data-testid="template-detail-use" onClick={() => onUse(template.body)}><Send className="size-4" />{t('Use template')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
