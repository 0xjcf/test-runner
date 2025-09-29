declare module "@aws-sdk/client-bedrock-runtime" {
  export interface InvokeModelCommandInput {
    modelId: string;
    contentType: string;
    accept?: string;
    body?: Uint8Array | string;
  }

  export interface InvokeModelCommandOutput {
    body?: Uint8Array | string;
  }

  export class InvokeModelCommand {
    constructor(input: InvokeModelCommandInput);
  }

  export class BedrockRuntimeClient {
    constructor(config: Record<string, unknown>);
    send(command: InvokeModelCommand): Promise<InvokeModelCommandOutput>;
  }
}
