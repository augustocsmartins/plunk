import {Input, Label} from '@plunk/ui';
import {EmailDomainInput} from './EmailDomainInput';
import {t} from '../lib/i18n';

interface EmailSettingsProps {
  from: string;
  fromName: string;
  replyTo: string;
  onFromChange: (value: string) => void;
  onFromNameChange: (value: string) => void;
  onReplyToChange: (value: string) => void;
  fromPlaceholder?: string;
  fromNamePlaceholder?: string;
  replyToPlaceholder?: string;
  layout?: 'vertical' | 'grid';
}

export function EmailSettings({
  from,
  fromName,
  replyTo,
  onFromChange,
  onFromNameChange,
  onReplyToChange,
  fromPlaceholder = 'hello',
  fromNamePlaceholder = t('Your Company'),
  replyToPlaceholder,
  layout = 'grid',
}: EmailSettingsProps) {
  // Reply-to defaults to the from address, so show it as the placeholder
  const effectiveReplyToPlaceholder = replyToPlaceholder || from || t('Same as From email');
  const GridWrapper = layout === 'grid' ? 'div' : 'div';
  const gridClassName = layout === 'grid' ? 'grid gap-4 md:grid-cols-2' : 'space-y-4';

  return (
    <div className="space-y-4">
      <GridWrapper className={gridClassName}>
        <div>
          <EmailDomainInput
            id="from"
            label={t('From email')}
            value={from}
            onChange={onFromChange}
            required
            placeholder={fromPlaceholder}
          />
        </div>

        <div>
          <Label htmlFor="fromName">{t('From name')}</Label>
          <Input
            id="fromName"
            type="text"
            value={fromName}
            onChange={e => onFromNameChange(e.target.value)}
            placeholder={fromNamePlaceholder}
          />
          <p className="text-xs text-neutral-500 mt-1">
            {t('The sender name that appears in the recipient\'s inbox. Defaults to your workspace name if not set.')}
          </p>
        </div>
      </GridWrapper>

      <GridWrapper className={layout === 'grid' ? 'grid gap-4 md:grid-cols-2' : ''}>
        <div>
          <Label htmlFor="replyTo">{t('Reply-To email')}</Label>
          <Input
            id="replyTo"
            type="email"
            value={replyTo}
            onChange={e => onReplyToChange(e.target.value)}
            placeholder={effectiveReplyToPlaceholder}
          />
          <p className="text-xs text-neutral-500 mt-1">
            {t('Where replies are sent. Can be on any domain. Defaults to the From email if not set.')}
          </p>
        </div>
      </GridWrapper>
    </div>
  );
}
