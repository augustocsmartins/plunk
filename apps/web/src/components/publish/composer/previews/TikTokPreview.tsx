import {PlainNetworkPreview, type PreviewProps} from './PreviewParts';

/** TikTok's preview: a skeleton until its block (stage 5) draws the network's own look. Registered in `ComposerPreviews`. */
export function TikTokPreview(props: PreviewProps) {
  return <PlainNetworkPreview {...props} testId="tiktok-preview" />;
}
