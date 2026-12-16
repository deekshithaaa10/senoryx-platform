import { Stack, type StackProps } from 'aws-cdk-lib';
import * as secrets from 'aws-cdk-lib/aws-secretsmanager';
import type { Construct } from 'constructs';

/**
 * Keys that a person fills in after the first deploy (AI, email, SMS), and the app's own signing key.
 * The AI code runs inside the API function today, so this stack has no functions of its own.
 */
export class IntelligentLayerStack extends Stack {
  readonly providerKeys: secrets.Secret;
  readonly appSecret: secrets.Secret;
  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);
    this.providerKeys = new secrets.Secret(this, 'ProviderKeys', {
      description: 'AI and messaging provider keys, as JSON of environment variables (ANTHROPIC_API_KEY, TWILIO_AUTH_TOKEN, ...). Filled in by a person.',
      secretObjectValue: {},
    });
    this.appSecret = new secrets.Secret(this, 'AppSecret', {
      description: 'APP_SECRET for the API and workers.',
      generateSecretString: { secretStringTemplate: JSON.stringify({}), generateStringKey: 'APP_SECRET', excludePunctuation: true, passwordLength: 64 },
    });
  }
}
