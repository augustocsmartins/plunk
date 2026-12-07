import {AI_PROMPT_MAX_LENGTH, characterCount} from '@plunk/shared';

import {useActiveWorkspace} from '../lib/contexts/ActiveWorkspaceProvider';
import {htmlToAiText, isHtmlDocument, isPlainEmailBody, textToHtml} from '../lib/emailAiText';
import {useTranslation} from '../lib/i18n';
import {AiSuggest} from './AiSuggest';

/**
 * The three AI actions of an e-mail editor (campaign or template; create and edit): subject lines, a drafted body and
 * variations of the current body. Each only lists suggestions; the person picks one with "Use". A drafted body is added
 * after what is already written, a variation replaces the body (the person has just chosen it), a subject replaces the subject.
 * A variation replaces the whole body, so it is only applied to a body made of paragraphs, line breaks and links in the visual
 * editor; with images, buttons, tables or other formatting, or in HTML mode, "Use" is disabled and says why (a drafted body is added
 * after the existing one, which is not possible after a full HTML document). Only text goes out: the name or subject as the brief, and the body as text with its links replaced by placeholders (the destinations stay in the browser and are put back when a variation is picked).
 */
export function EmailAiTools({name, subject, body, htmlMode = false, onSubject, onBody}: {name: string; subject: string; body: string; /** The editor is showing the HTML source. */ htmlMode?: boolean; onSubject: (value: string) => void; onBody: (html: string) => void}) {
  const {t} = useTranslation();
  const {activeWorkspace} = useActiveWorkspace();
  if (!activeWorkspace) return null;
  const path = `/workspaces/${activeWorkspace.id}/ai/email`;
  const brief = name.trim() || subject.trim();
  const {text: bodyText, links} = htmlToAiText(body);
  // The same limit the server applies to `current_content` (AI_PROMPT_MAX_LENGTH, in characters).
  const bodyTooLong = characterCount(bodyText) > AI_PROMPT_MAX_LENGTH;
  return (
    <div className="flex flex-wrap items-start gap-2">
      <AiSuggest path={path} body={{task: 'subject', brief}} label={t('Suggest subjects')} disabled={!brief} onPick={onSubject} />
      <AiSuggest path={path} body={{task: 'body', brief}} label={t('Draft body')} disabled={!brief} onPick={text => onBody(`${body}${textToHtml(text)}`)}
        canUse={() => (isHtmlDocument(body) ? t('The body is a full HTML document: a drafted body cannot be added after it. Edit the HTML by hand.') : null)} />
      <AiSuggest path={path} body={{task: 'variations', current_content: bodyText}} label={t('Suggest body variations')} disabled={!bodyText || bodyTooLong} snapshot={links}
        notice={bodyTooLong ? t('The body is longer than {limit} characters, the most the AI takes. Shorten it to ask for variations.', {limit: AI_PROMPT_MAX_LENGTH}) : undefined}
        canUse={(text, snapshot) => {
          if (htmlMode) return t('The editor is in HTML mode: a suggestion would replace your HTML with plain paragraphs. Edit the HTML by hand.');
          if (!isPlainEmailBody(body)) return t('This body has images, buttons, tables or other formatting that a suggestion would flatten into plain paragraphs. Edit it by hand, or suggest again on a plain-text body.');
          const asked = (snapshot as string[] | undefined) ?? [];
          if (asked.length !== links.length || asked.some((href, index) => href !== links[index])) return t('The links of the body changed after this suggestion. Suggest again.');
          return asked.every((_, index) => text.includes(`[[L${index + 1}]]`)) ? null : t('This variation dropped a link of the body. Suggest again.');
        }}
        onPick={(text, snapshot) => onBody(textToHtml(text, (snapshot as string[] | undefined) ?? links))} />
    </div>
  );
}
