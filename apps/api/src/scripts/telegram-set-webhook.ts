import '../app/constants.js';
import {TelegramConnection, telegramConfig} from '../services/social/TelegramConnection.js';

// Registers the Telegram bot webhook (URL and secret token). Run once after setting the TELEGRAM_* variables.
try {
  const url = await TelegramConnection.registerWebhook(telegramConfig());
  console.log(`Telegram webhook registered: ${url}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Could not register the Telegram webhook.');
  process.exitCode = 1;
}
process.exit();
