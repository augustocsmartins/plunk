import {PlainNetworkPreview, type PreviewProps} from './PreviewParts';

/** Facebook's preview: a skeleton until its block (stage 5) draws the network's own look. Registered in `ComposerPreviews`. */
export function FacebookPreview(props: PreviewProps) {
  return <PlainNetworkPreview {...props} testId="facebook-preview" />;
}
