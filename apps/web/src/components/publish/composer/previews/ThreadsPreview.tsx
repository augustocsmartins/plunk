import {PlainNetworkPreview, type PreviewProps} from './PreviewParts';

/** Threads's preview: a skeleton until its block (stage 5) draws the network's own look. Registered in `ComposerPreviews`. */
export function ThreadsPreview(props: PreviewProps) {
  return <PlainNetworkPreview {...props} testId="threads-preview" />;
}
