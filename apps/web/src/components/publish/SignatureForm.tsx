import {validateSignatureInput} from '@plunk/shared';
import type {SignatureDto} from '@plunk/types';
import {Button, DialogFooter, Input, Label, Textarea} from '@plunk/ui';
import {useEffect, useState} from 'react';

import {createSignature, updateSignature} from '../../lib/hooks/useWorkspaceLibrary';
import {useTranslation} from '../../lib/i18n';
import {fieldErrors} from '../../lib/ruleMessages';

/** The name and content of a signature; the create dialog, the edit dialog and (D6) the composer's signature panel use it. */
export function SignatureForm({workspaceId, mode, idPrefix, signature, compact = false, onDone, onCancel}: {
  workspaceId: string; mode: 'create' | 'edit'; idPrefix: string; signature?: SignatureDto | null; compact?: boolean;
  onDone: (saved: SignatureDto) => void; onCancel: () => void;
}) {
  const {t} = useTranslation();
  const [name, setName] = useState(signature?.name ?? '');
  const [content, setContent] = useState(signature?.content ?? '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [processing, setProcessing] = useState(false);

  useEffect(() => {
    setName(signature?.name ?? '');
    setContent(signature?.content ?? '');
    setErrors({});
  }, [signature?.id, signature?.name, signature?.content]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const checked = validateSignatureInput({name, content});
    if (!checked.ok) return setErrors(fieldErrors(checked.errors));
    setErrors({});
    setProcessing(true);
    try {
      if (mode === 'edit' && signature) {
        await updateSignature(workspaceId, signature.id, checked.value);
        onDone({id: signature.id, ...checked.value});
      } else {
        onDone(await createSignature(workspaceId, checked.value));
        setName('');
        setContent('');
      }
    } catch (error) {
      setErrors({name: error instanceof Error ? error.message : t('Could not save the signature. Please try again.')});
    } finally {
      setProcessing(false);
    }
  };

  const placeholder = '#marketing #socialmedia\nLearn more: https://yourbrand.com';
  const Footer = compact ? 'div' : DialogFooter;
  const submitLabel = mode === 'create' ? t('Create signature') : t('Save changes');
  const submittingLabel = mode === 'create' ? t('Creating...') : t('Saving...');
  return (
    <form className="flex min-h-0 flex-col" noValidate onSubmit={event => void submit(event)}>
      <div className={compact ? 'space-y-3' : 'space-y-4'}>
        <div className="grid gap-2">
          <Label htmlFor={`${idPrefix}-name`}>{t('Name')}</Label>
          <Input id={`${idPrefix}-name`} data-testid={`${idPrefix}-name`} value={name} placeholder={t('e.g. Marketing, Travel, Brand sign-off')} aria-invalid={Boolean(errors.name)} onChange={event => setName(event.target.value)} />
          {errors.name && <p className="text-sm text-red-600">{errors.name}</p>}
        </div>
        <div className="grid gap-2">
          <Label htmlFor={`${idPrefix}-content`}>{t('Content')}</Label>
          <Textarea id={`${idPrefix}-content`} data-testid={`${idPrefix}-content`} value={content} rows={4} placeholder={t(placeholder)} aria-invalid={Boolean(errors.content)} onChange={event => setContent(event.target.value)} />
          {errors.content && <p className="text-sm text-red-600">{errors.content}</p>}
        </div>
      </div>
      <Footer className={compact ? 'mt-auto flex justify-end gap-2 pt-4' : 'mt-6'}>
        <Button type="button" variant="ghost" data-testid={`cancel-${idPrefix}`} onClick={onCancel}>{t('Cancel')}</Button>
        <Button type="submit" data-testid={`submit-${idPrefix}`} disabled={processing}>{processing ? submittingLabel : submitLabel}</Button>
      </Footer>
    </form>
  );
}
