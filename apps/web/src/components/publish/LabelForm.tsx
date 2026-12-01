import {validateLabelInput} from '@plunk/shared';
import type {LabelDto} from '@plunk/types';
import {Button, DialogFooter, Input, Label} from '@plunk/ui';
import {useEffect, useState} from 'react';

import {createLabel, updateLabel} from '../../lib/hooks/useWorkspaceLibrary';
import {useTranslation} from '../../lib/i18n';
import {fieldErrors} from '../../lib/ruleMessages';
import {HexColorInput} from './HexColorInput';

export const DEFAULT_LABEL_COLOR = '#7c3aed';

type Mode = 'create' | 'edit';

/**
 * The name and color of a label, shared by the create dialog, the edit dialog and the filter popover (`compact`). The shared rules
 * run first, so the page shows the same messages the API would send; a refusal from the server shows under the name.
 */
export function LabelForm({workspaceId, mode, idPrefix, label, compact = false, onDone, onCancel}: {
  workspaceId: string; mode: Mode; idPrefix: string; label?: Pick<LabelDto, 'id' | 'name' | 'color'> | null; compact?: boolean;
  onDone: (saved: Pick<LabelDto, 'id' | 'name' | 'color'>) => void; onCancel: () => void;
}) {
  const {t} = useTranslation();
  const [name, setName] = useState(label?.name ?? '');
  const [color, setColor] = useState(label?.color ?? DEFAULT_LABEL_COLOR);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [processing, setProcessing] = useState(false);

  useEffect(() => {
    setName(label?.name ?? '');
    setColor(label?.color ?? DEFAULT_LABEL_COLOR);
    setErrors({});
  }, [label?.id, label?.name, label?.color]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const checked = validateLabelInput({name, color});
    if (!checked.ok) return setErrors(fieldErrors(checked.errors));
    setErrors({});
    setProcessing(true);
    try {
      if (mode === 'edit' && label) {
        await updateLabel(workspaceId, label.id, checked.value);
        onDone({id: label.id, ...checked.value});
      } else {
        const created = await createLabel(workspaceId, checked.value);
        onDone({id: created.id, name: created.name, color: created.color});
        setName('');
        setColor(DEFAULT_LABEL_COLOR);
      }
    } catch (error) {
      setErrors({name: error instanceof Error ? error.message : t('Something went wrong!')});
    } finally {
      setProcessing(false);
    }
  };

  const copy = mode === 'create'
    ? {name: t('Name'), placeholder: t('Enter label name...'), color: t('Color'), submit: t('Create Label'), submitting: t('Creating...')}
    : {name: t('Name'), placeholder: t('Enter label name...'), color: t('Color'), submit: t('Save Changes'), submitting: t('Saving...')};
  const Footer = compact ? 'div' : DialogFooter;

  return (
    <form className="flex min-h-0 flex-col" noValidate onSubmit={event => void submit(event)}>
      <div className={compact ? 'space-y-3' : 'space-y-6'}>
        <div className="space-y-2">
          <Label htmlFor={`${idPrefix}-name`}>{copy.name}</Label>
          <Input id={`${idPrefix}-name`} data-testid={`${idPrefix}-name`} value={name} placeholder={copy.placeholder} className={errors.name ? 'border-red-500' : ''} onChange={event => setName(event.target.value)} />
          {errors.name && <p className="text-sm text-red-600">{errors.name}</p>}
        </div>
        <div className="space-y-2">
          <Label>{copy.color}</Label>
          <HexColorInput value={color} name="color" onChange={value => setColor(value ?? '')} />
          {errors.color && <p className="text-sm text-red-600">{errors.color}</p>}
        </div>
      </div>
      <Footer className={compact ? 'mt-auto flex justify-end gap-2 pt-4' : 'mt-6'}>
        <Button type="button" variant="ghost" data-testid={`cancel-${idPrefix}`} onClick={onCancel}>{t('Cancel')}</Button>
        <Button type="submit" data-testid={`submit-${idPrefix}`} disabled={processing}>{processing ? copy.submitting : copy.submit}</Button>
      </Footer>
    </form>
  );
}
