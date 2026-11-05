import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Anything that can deliver a text message to an Egyptian mobile number. */
export interface SmsProvider {
  send(phone: string, message: string): Promise<void>;
}

/** Development provider: writes the message to the server log instead of sending it. */
class ConsoleSmsProvider implements SmsProvider {
  private readonly log = new Logger('SMS');
  async send(phone: string, message: string) {
    this.log.warn(`[DEV — not sent] to ${phone}: ${message}`);
  }
}

/**
 * Picks the provider from SMS_PROVIDER. Only "console" exists for now;
 * SMS Misr is planned — add its adapter here (one class implementing SmsProvider).
 */
@Injectable()
export class SmsService implements SmsProvider {
  private readonly provider: SmsProvider;
  readonly isDev: boolean;

  constructor(config: ConfigService) {
    const name = config.get<string>('SMS_PROVIDER') ?? 'console';
    switch (name) {
      case 'console':
        this.provider = new ConsoleSmsProvider();
        break;
      default:
        throw new Error(`Unknown SMS_PROVIDER "${name}"`);
    }
    this.isDev = name === 'console';
  }

  send(phone: string, message: string) {
    return this.provider.send(phone, message);
  }
}
