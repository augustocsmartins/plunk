import {ConditionStepDialog} from './ConditionStepDialog';
import {DelayStepDialog} from './DelayStepDialog';
import {InstagramStepDialog} from './InstagramStepDialog';
import {ExitStepDialog} from './ExitStepDialog';
import {SendEmailStepDialog} from './SendEmailStepDialog';
import {SendWhatsAppStepDialog} from './SendWhatsAppStepDialog';
import {UpdateContactStepDialog} from './UpdateContactStepDialog';
import {WaitForEventStepDialog} from './WaitForEventStepDialog';
import {WebhookStepDialog} from './WebhookStepDialog';
import {type EditStepDialogProps} from './shared';

export function EditStepDialog(props: EditStepDialogProps) {
  switch (props.step.type) {
    case 'INSTAGRAM_DM':
    case 'INSTAGRAM_PUBLIC_REPLY':
    case 'INSTAGRAM_FOLLOW_GATE':
      return <InstagramStepDialog {...props} />;
    case 'SEND_EMAIL':
      return <SendEmailStepDialog {...props} />;
    case 'SEND_WHATSAPP':
      return <SendWhatsAppStepDialog {...props} />;
    case 'DELAY':
      return props.instagram ? <InstagramStepDialog {...props} /> : <DelayStepDialog {...props} />;
    case 'CONDITION':
      return <ConditionStepDialog {...props} />;
    case 'WAIT_FOR_EVENT':
      return <WaitForEventStepDialog {...props} />;
    case 'WEBHOOK':
      return <WebhookStepDialog {...props} />;
    case 'UPDATE_CONTACT':
      return <UpdateContactStepDialog {...props} />;
    case 'EXIT':
      return <ExitStepDialog {...props} />;
    default:
      return null;
  }
}
