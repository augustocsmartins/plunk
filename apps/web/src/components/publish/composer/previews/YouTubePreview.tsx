import {PlainNetworkPreview, type PreviewProps} from './PreviewParts';

/** YouTube's preview: a skeleton until its block (stage 5) draws the network's own look. Registered in `ComposerPreviews`. */
export function YouTubePreview(props: PreviewProps) {
  return <PlainNetworkPreview {...props} testId="youtube-preview" />;
}
