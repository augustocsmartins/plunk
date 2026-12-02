import {PlainNetworkPreview, type PreviewProps} from './PreviewParts';

/** Telegram's preview: a skeleton until its block (stage 5) draws the network's own look. Registered in `ComposerPreviews`. */
export function TelegramPreview(props: PreviewProps) {
  return <PlainNetworkPreview {...props} testId="telegram-preview" />;
}
