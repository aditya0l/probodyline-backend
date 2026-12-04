import { Injectable, Logger } from '@nestjs/common';
import { SNSClient, PublishCommand } from '@aws-sdk/client-sns';
import { ConfigService } from '@nestjs/config';
import { awsCredentials } from '../common/aws-credentials';

@Injectable()
export class SmsService {
  private readonly logger = new Logger(SmsService.name);
  private snsClient: SNSClient;

  constructor(private configService: ConfigService) {
    this.snsClient = new SNSClient({
      region: this.configService.get<string>('AWS_REGION') || 'ap-south-1',
      credentials: awsCredentials(),
    });
  }

  async sendOtp(phone: string, otp: string): Promise<boolean> {
    const message = `Your Probodyline verification code is: ${otp}. Valid for 10 minutes.`;
    
    // Fake the SMS only outside production when no AWS keys are set (local dev),
    // or when SMS_MOCK=true. In production the server's IAM role sends it.
    const mock = process.env.SMS_MOCK === 'true' || (process.env.NODE_ENV !== 'production' && !awsCredentials());
    if (mock) {
      this.logger.warn(`[MOCK SMS] To ${phone}: ${message}`);
      return true;
    }

    try {
      const command = new PublishCommand({
        Message: message,
        PhoneNumber: phone,
      });
      
      const response = await this.snsClient.send(command);
      this.logger.log(`SMS sent successfully to ${phone}. MessageId: ${response.MessageId}`);
      return true;
    } catch (error) {
      this.logger.error(`Failed to send SMS to ${phone}`, error.stack);
      return false;
    }
  }
}
