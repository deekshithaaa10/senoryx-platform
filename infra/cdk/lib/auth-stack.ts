import { CfnOutput, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import * as cognito from 'aws-cdk-lib/aws-cognito';
import type { Construct } from 'constructs';
import type { EnvSettings } from './environments.ts';

/** Cognito, ready for when S1 moves sign-in from email codes to Cognito. Nothing uses it yet. */
export class AuthStack extends Stack {
  readonly userPool: cognito.UserPool;
  constructor(scope: Construct, id: string, s: EnvSettings, props: StackProps) {
    super(scope, id, props);
    this.userPool = new cognito.UserPool(this, 'Users', {
      userPoolName: `senoryx-${s.label.toLowerCase()}`,
      selfSignUpEnabled: false, signInAliases: { email: true }, signInCaseSensitive: false,
      customAttributes: { tenant_id: new cognito.StringAttribute({ mutable: true }), role: new cognito.StringAttribute({ mutable: true }) },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY, removalPolicy: RemovalPolicy.RETAIN,
    });
    const client = this.userPool.addClient('Web', { authFlows: { custom: true, userSrp: true }, generateSecret: false, preventUserExistenceErrors: true });
    new CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId });
    new CfnOutput(this, 'UserPoolClientId', { value: client.userPoolClientId });
  }
}
