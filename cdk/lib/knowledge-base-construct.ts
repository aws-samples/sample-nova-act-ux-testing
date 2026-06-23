// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0

import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as cdk from "aws-cdk-lib";
import * as customResources from "aws-cdk-lib/custom-resources";
import * as oss from "aws-cdk-lib/aws-opensearchserverless";
import * as s3 from "aws-cdk-lib/aws-s3";
import { Construct } from "constructs";
import { aws_bedrock as bedrock } from "aws-cdk-lib";

import * as path from "path";

// This is a custom construct designed to facilitate the quick deployment of more knowledge bases if that becomes necessary for this project
// You can create another knowledge base with the following parameters: kbName: name for the knowledge base

export interface KbConstructProps {
  accessLogsBucket: s3.IBucket;
}

export class KbConstruct extends Construct {
  public readonly knowledgeBaseId: string;
  public readonly knowledgeBaseArn: string;

  constructor(scope: Construct, id: string, props: KbConstructProps) {
    super(scope, id);

    const indexLambdaCloudWatchLogsPolicy = new iam.PolicyDocument({
      statements: [
        new iam.PolicyStatement({
          effect: iam.Effect.ALLOW,
          actions: ["logs:CreateLogStream", "logs:PutLogEvents"],
          resources: [`*`],
        }),
      ],
    });

    // Role for the custom resource lambda that will create the index on each aoss
    const indexLambdaRole = new iam.Role(this, "IndexLambdaRole", {
      assumedBy: new iam.ServicePrincipal("lambda.amazonaws.com"),
    });

    indexLambdaRole.attachInlinePolicy(
      new iam.Policy(this, "IndexLambdaCloudWatchLogsPolicy", {
        document: indexLambdaCloudWatchLogsPolicy,
      })
    );

    // Role for the knowledge base to access the data, aoss, and the embeddings model in Amazon Bedrock
    const knowledgeBaseRole = new iam.Role(this, "knowledgeBaseRole", {
      assumedBy: new iam.ServicePrincipal("bedrock.amazonaws.com"),
    });

    // Create collection
    const kbCollection = new oss.CfnCollection(
      this,
      "kbCollection",
      {
        name: `nova-act-collection`,
        description: "",
        type: "VECTORSEARCH",
      }
    );

    //encryption policy and network policy can be the same for both
    const securityPolicy = new oss.CfnSecurityPolicy(
      this,
      "SecurityPolicy",
      {
        name: `nova-act-securitypolicy`,
        type: "encryption",
        policy: JSON.stringify({
          Rules: [
            {
              ResourceType: "collection",
              Resource: [`collection/${kbCollection.name}`],
            },
          ],
          AWSOwnedKey: true,
        }),
      }
    );

    const networkPolicy = new oss.CfnSecurityPolicy(
      this,
      "NetworkPolicy",
      {
        name: `nova-act-networkpolicy`,
        type: "network",
        policy: JSON.stringify([
          {
            Rules: [
              {
                ResourceType: "collection",
                Resource: [`collection/${kbCollection.name}`],
              },
            ],
            AllowFromPublic: true,
          },
        ]),
      }
    );

    // data access policy
    const sportsDataAccessPolicy = new oss.CfnAccessPolicy(
      this,
      "DataAccessPolicy",
      {
        name: `nova-act-dataaccesspolicy`,
        type: "data",
        policy: JSON.stringify([
          {
            Rules: [
              {
                ResourceType: "collection",
                Resource: [`collection/${kbCollection.name}`],
                Permission: [
                  "aoss:CreateCollectionItems",
                  "aoss:DeleteCollectionItems",
                  "aoss:UpdateCollectionItems",
                  "aoss:DescribeCollectionItems",
                ],
              },
              {
                ResourceType: "index",
                Resource: [`index/${kbCollection.name}/*`],
                Permission: [
                  "aoss:CreateIndex",
                  "aoss:DeleteIndex",
                  "aoss:UpdateIndex",
                  "aoss:DescribeIndex",
                  "aoss:ReadDocument",
                  "aoss:WriteDocument",
                ],
              },
            ],
            Principal: [knowledgeBaseRole.roleArn, indexLambdaRole.roleArn],
          },
        ]),
      }
    );

    kbCollection.addDependency(securityPolicy);
    kbCollection.addDependency(networkPolicy);
    kbCollection.addDependency(sportsDataAccessPolicy);


    const datasetS3Bucket = new s3.Bucket(this, "dataset-bucket", {
      versioned: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      serverAccessLogsBucket: props.accessLogsBucket,
      serverAccessLogsPrefix: "kb-dataset/",
      enforceSSL: true,
    });

    datasetS3Bucket.grantRead(knowledgeBaseRole);

    // Custom resource lambda must be called after aoss creation but before the kb creation to create an index
    const customResourceHandlerLambda = new lambda.Function(this, "CollectionIndexCreator", {
        code: lambda.Code.fromAssetImage(path.join(__dirname, "../../lambda/index-creator")),
        handler: lambda.Handler.FROM_IMAGE,
        runtime: lambda.Runtime.FROM_IMAGE,
        timeout: cdk.Duration.minutes(6),
        architecture: lambda.Architecture.ARM_64,
        role: indexLambdaRole,
    });

    const indexCreator = new customResources.AwsCustomResource(
    this,
    "CustomCollectionIndexCreator",
    {
        onCreate: {
        service: "Lambda",
        action: "invoke",
        parameters: {
            FunctionName: customResourceHandlerLambda.functionName,
            Payload: JSON.stringify({
            RequestType: "Create",
            ResourceProperties: {
                collection: kbCollection.name,
                endpoint: kbCollection.attrCollectionEndpoint,
                vector_index_name: "bedrock-knowledge-base-default-index",
                vector_size: 1536,
                metadata_field: "AMAZON_BEDROCK_METADATA",
                text_field: "AMAZON_BEDROCK_TEXT_CHUNK",
                vector_field: "bedrock-knowledge-base-default-vector",
            },
            }),
        },
        physicalResourceId: customResources.PhysicalResourceId.of(
            `NovaActCustomCollectionIndexCreator`
        ),
        },
        policy: customResources.AwsCustomResourcePolicy.fromStatements([
        new iam.PolicyStatement({
            actions: ['lambda:InvokeFunction'],
            resources: [customResourceHandlerLambda.functionArn],
        })
        ]),
    }
    );

    indexLambdaRole.addManagedPolicy(
  iam.ManagedPolicy.fromAwsManagedPolicyName('service-role/AWSLambdaBasicExecutionRole')
);


    // Give permissions to the Lambda Role to execute the AWS API operations
    indexLambdaRole.addToPolicy(
      new iam.PolicyStatement({
        sid: "IndexCreationLambdaAccessPolicy",
        effect: iam.Effect.ALLOW,
        resources: [kbCollection.attrArn],
        actions: ["aoss:APIAccessAll"],
      })
    );

    const knowledgeBase = new bedrock.CfnKnowledgeBase(this, "KnowledgeBase", {
      name: "NovaActDocumentationKB",
      roleArn: knowledgeBaseRole.roleArn,
      knowledgeBaseConfiguration: {
        type: "VECTOR",
        vectorKnowledgeBaseConfiguration: {
          embeddingModelArn: `arn:aws:bedrock:${cdk.Aws.REGION}::foundation-model/amazon.titan-embed-g1-text-02`,
        },
      },
      storageConfiguration: {
        type: "OPENSEARCH_SERVERLESS",
        opensearchServerlessConfiguration: {
          collectionArn: kbCollection.attrArn,
          vectorIndexName: "bedrock-knowledge-base-default-index",
          fieldMapping: {
            metadataField: "AMAZON_BEDROCK_METADATA",
            textField: "AMAZON_BEDROCK_TEXT_CHUNK",
            vectorField: "bedrock-knowledge-base-default-vector",
          },
        },
      },
    });

    // Resource creation order
    // AOSS collection -> customResourceHandlerLambda -> indexCreator -> (invoking customResourceHandlerLambda creating the index) -> knowledgeBase
    customResourceHandlerLambda.node.addDependency(kbCollection);
    indexCreator.node.addDependency(customResourceHandlerLambda);
    knowledgeBase.node.addDependency(indexCreator);

    // Knowledge Base requires AOSS all perms
    knowledgeBaseRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["aoss:*"],
        resources: [kbCollection.attrArn],
      })
    );

    const knowledgeBaseDataSource = new bedrock.CfnDataSource(
      this,
      "knowledgeBaseDataSource",
      {
        dataSourceConfiguration: {
          s3Configuration: {
            bucketArn: datasetS3Bucket.bucketArn,
          },
          type: "S3",
        },
        knowledgeBaseId: knowledgeBase.attrKnowledgeBaseId,
        name: "KnowledgeBaseDataSource",
        vectorIngestionConfiguration: {
          chunkingConfiguration: {
            chunkingStrategy: "SEMANTIC",
            semanticChunkingConfiguration: {
              maxTokens: 300,
              bufferSize: 0,
              breakpointPercentileThreshold: 95,
            },
          },
        },
      }
    );

    // Create the Amazon Bedrock policy
    const bedrockPolicy = new iam.PolicyDocument({
      statements: [
        new iam.PolicyStatement({
          actions: ["bedrock:InvokeModel"],
          resources: [`arn:aws:bedrock:${cdk.Aws.REGION}::foundation-model/amazon.titan-embed-g1-text-02`],
        }),
      ],
    });

    knowledgeBaseRole.attachInlinePolicy(
      new iam.Policy(this, "KbBedrockPolicy", {
        document: bedrockPolicy,
      })
    );

    this.knowledgeBaseId = knowledgeBase.attrKnowledgeBaseId;
    this.knowledgeBaseArn = knowledgeBase.attrKnowledgeBaseArn;
  }
}
