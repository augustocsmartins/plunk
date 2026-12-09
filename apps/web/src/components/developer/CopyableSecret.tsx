import {Button} from '@plunk/ui';
import {Check, Copy} from 'lucide-react';
import {useState} from 'react';

import {useTranslation} from '../../lib/i18n';

/** A secret in a box with a copy button (the key text and the signing secret). */
export function CopyableSecret({value, testId}: {value: string; testId?: string}) {
  const {t} = useTranslation();
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // The text is on screen: copying by hand still works.
    }
  };
  return (
    <div className="flex items-center gap-2 rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2">
      <code data-testid={testId} className="min-w-0 flex-1 select-all break-all font-mono text-xs text-neutral-900">{value}</code>
      <Button type="button" variant="ghost" size="sm" onClick={() => void copy()} aria-label={t('Copy')}>
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      </Button>
    </div>
  );
}
