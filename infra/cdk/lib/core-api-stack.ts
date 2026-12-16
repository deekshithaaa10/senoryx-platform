import { CfnOutput, Duration, Stack, type StackProps } from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import type * as lambda from 'aws-cdk-lib/aws-lambda';
import type { Construct } from 'constructs';
import { allowFiles, appFunction, type StackInputs } from './function.ts';

/** The API: one function running the Hono app behind an HTTP API. It gets only the non-owner login. */
export class CoreApiStack extends Stack {
  readonly api: apigw.HttpApi;
  readonly fn: lambda.Function;
  constructor(scope: Construct, id: string, p: StackInputs, props: StackProps) {
    super(scope, id, props);
    this.fn = appFunction(this, 'ApiFunction', { ...p, timeout: Duration.seconds(29), memory: 1024, dbSecret: p.net.serviceSecret });
    allowFiles(this.fn, p.net);
    this.api = new apigw.HttpApi(this, 'Api', { defaultIntegration: new HttpLambdaIntegration('App', this.fn) });
    new CfnOutput(this, 'ApiUrl', { value: this.api.apiEndpoint });
  }
}
