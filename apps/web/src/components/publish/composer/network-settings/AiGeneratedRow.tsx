import {Switch, Tooltip, TooltipContent, TooltipProvider, TooltipTrigger} from '@plunk/ui';
import {Info} from 'lucide-react';

import {useTranslation} from '../../../../lib/i18n';
import {SettingsRow, SettingsSection} from './SettingsRow';

/** "AI-generated" label switch (TryPost `AiGeneratedRow`): tells viewers the content was generated or edited with AI. */
export function AiGeneratedRow({testId, checked, disabled, onChange}: {testId: string; checked: boolean; disabled?: boolean; onChange: (value: boolean) => void}) {
  const {t} = useTranslation();
  const hint = t('Tell viewers your content was generated or edited with AI.');
  return (
    <SettingsSection>
      <SettingsRow
        label={t('AI-generated')}
        labelContent={
          <span className="inline-flex items-center gap-1.5">
            <span>{t('AI-generated')}</span>
            <TooltipProvider delayDuration={150}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button type="button" className="rounded-full text-neutral-500" data-testid={`${testId}-info`} aria-label={hint}>
                    <Info className="size-4" />
                  </button>
                </TooltipTrigger>
                <TooltipContent side="top" data-testid={`${testId}-tooltip`}>{hint}</TooltipContent>
              </Tooltip>
            </TooltipProvider>
          </span>
        }
      >
        <div className="flex min-h-8 items-center">
          <Switch checked={checked} onCheckedChange={onChange} data-testid={testId} disabled={disabled} aria-label={t('AI-generated')} />
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
