import {PlainNetworkPreview, type PreviewProps} from './PreviewParts';

/** Pinterest's preview: a skeleton until its block (stage 5) draws the network's own look. Registered in `ComposerPreviews`. */
export function PinterestPreview(props: PreviewProps) {
  return <PlainNetworkPreview {...props} testId="pinterest-preview" />;
}
