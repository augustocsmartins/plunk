import type {SignatureDto} from '@plunk/types';
import {Button, Input, Popover, PopoverContent, PopoverTrigger} from '@plunk/ui';
import {Pencil, Plus, Signature as SignatureIcon, Smile} from 'lucide-react';
import {type ReactNode, useState} from 'react';

import {useTranslation} from '../../../lib/i18n';
import {SignatureForm} from '../SignatureForm';

const EMOJIS = '😀 😃 😄 😁 😆 😅 😂 🤣 😊 😇 🙂 😉 😍 🥰 😘 😎 🤩 🥳 😭 😢 😡 🤔 🙌 👏 👍 👎 🙏 💪 🔥 ✨ 🎉 ❤️ 🧡 💛 💚 💙 💜 🚀 ⭐ 💡 📸 🎬 📣 ✅ ❌ ⚡ 🌟 🌈 ☀️ 🍕 🍔 ☕ 🎁'.split(' ');

/**
 * The toolbar under a card's text (TryPost `ComposerEditorToolbar`): emoji, signatures (insert, create and edit in the popover
 * without losing the draft) and the slots D5 and D6 fill (`media` source menu, polls come with stage 5).
 */
export function ComposerEditorToolbar({testIdPrefix, workspaceId, signatures, onSelectEmoji, onSelectSignature, onSaveSignature, extra}: {testIdPrefix: string; workspaceId: string | undefined; signatures: SignatureDto[]; onSelectEmoji: (emoji: string) => void; onSelectSignature: (signature: SignatureDto) => void; onSaveSignature: (signature: SignatureDto) => void; extra?: ReactNode}) {
  const {t} = useTranslation();
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [emojiSearch, setEmojiSearch] = useState('');
  const [signaturesOpen, setSignaturesOpen] = useState(false);
  const [form, setForm] = useState<{mode: 'create' | 'edit'; signature?: SignatureDto} | null>(null);

  return (
    <div className="flex items-center gap-1" data-testid={`${testIdPrefix}-toolbar`}>
      {extra}
      <Popover open={emojiOpen} onOpenChange={setEmojiOpen}>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="icon" aria-label={t('Emoji')} data-testid={`${testIdPrefix}-emoji`}><Smile className="size-4" /></Button>
        </PopoverTrigger>
        <PopoverContent className="w-72 p-2">
          <Input type="search" value={emojiSearch} placeholder={t('Search emoji')} aria-label={t('Search emoji')} onChange={event => setEmojiSearch(event.target.value)} />
          <div className="mt-2 grid max-h-52 grid-cols-8 gap-1 overflow-y-auto">
            {EMOJIS.map(emoji => (
              <button key={emoji} type="button" className="rounded p-1 text-lg hover:bg-neutral-100" data-testid={`${testIdPrefix}-emoji-${emoji}`} onClick={() => {
                onSelectEmoji(emoji);
                setEmojiOpen(false);
              }}>{emoji}</button>
            ))}
          </div>
        </PopoverContent>
      </Popover>
      <Popover open={signaturesOpen} onOpenChange={open => {
        setSignaturesOpen(open);
        if (!open) setForm(null);
      }}>
        <PopoverTrigger asChild>
          <Button type="button" variant="ghost" size="icon" aria-label={t('Signatures')} data-testid={`${testIdPrefix}-signature`}><SignatureIcon className="size-4" /></Button>
        </PopoverTrigger>
        <PopoverContent className="w-80 p-3" data-testid={`${testIdPrefix}-signature-panel`}>
          {form && workspaceId ? (
            <div>
              <h3 className="mb-3 text-sm font-semibold">{form.mode === 'edit' ? t('Edit signature') : t('Create signature')}</h3>
              <SignatureForm workspaceId={workspaceId} mode={form.mode} idPrefix={`${testIdPrefix}-signature-form`} signature={form.signature} compact onCancel={() => setForm(null)} onDone={saved => {
                onSaveSignature(saved);
                setForm(null);
              }} />
            </div>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold">{t('Signatures')}</h3>
                <Button type="button" size="icon" variant="outline" className="size-7" aria-label={t('Create signature')} data-testid={`${testIdPrefix}-signature-create`} onClick={() => setForm({mode: 'create'})}><Plus className="size-4" /></Button>
              </div>
              {signatures.length === 0 && <p className="py-4 text-center text-sm text-neutral-500">{t('No signatures yet')}</p>}
              {signatures.map(signature => (
                <div key={signature.id} className="flex items-center gap-1 rounded-md hover:bg-neutral-100">
                  <button type="button" className="min-w-0 flex-1 px-2 py-1.5 text-left text-sm" data-testid={`${testIdPrefix}-signature-option-${signature.id}`} onClick={() => {
                    onSelectSignature(signature);
                    setSignaturesOpen(false);
                  }}>
                    <span className="block truncate font-medium">{signature.name}</span>
                    <span className="block truncate text-xs text-neutral-500">{signature.content}</span>
                  </button>
                  <Button type="button" size="icon" variant="ghost" className="size-7" aria-label={t('Edit signature')} data-testid={`${testIdPrefix}-signature-edit-${signature.id}`} onClick={() => setForm({mode: 'edit', signature})}><Pencil className="size-3.5" /></Button>
                </div>
              ))}
            </div>
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}
