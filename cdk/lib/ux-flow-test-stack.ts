// Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
// SPDX-License-Identifier: MIT-0

import * as cdk from "aws-cdk-lib";
import * as dynamodb from "aws-cdk-lib/aws-dynamodb";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3n from "aws-cdk-lib/aws-s3-notifications";
import * as path from "path";
import { Construct } from "constructs";
import * as ecs from "aws-cdk-lib/aws-ecs";
import * as ecr from "aws-cdk-lib/aws-ecr-assets";
import * as iam from "aws-cdk-lib/aws-iam";
import * as apigateway from "aws-cdk-lib/aws-apigateway";
import * as logs from "aws-cdk-lib/aws-logs";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as wafv2 from "aws-cdk-lib/aws-wafv2";
import { NagSuppressions } from 'cdk-nag';
import { KbConstruct } from './knowledge-base-construct';

export interface UXFlowTestStackProps extends cdk.StackProps {
  vpc?: ec2.IVpc;
}

export class UXFlowTestStack extends cdk.Stack {
  public readonly vpc: ec2.IVpc;
  public readonly api: apigateway.RestApi;
  public readonly userPool: cognito.UserPool;
  public readonly userPoolClient: cognito.UserPoolClient;
  public readonly identityPool: cognito.CfnIdentityPool;

  constructor(scope: Construct, id: string, props?: UXFlowTestStackProps) {
    super(scope, id, props);

    // Use provided VPC or create new one
    this.vpc = props?.vpc ?? this.createVpc();

    const accessLogsBucket = new s3.Bucket(this, "AccessLogsBucket", {
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      enforceSSL: true,
    });

    const tasksBucket = new s3.Bucket(this, "tasks-bucket", {
      versioned: true,
      encryption: s3.BucketEncryption.S3_MANAGED,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      serverAccessLogsBucket: accessLogsBucket,
      serverAccessLogsPrefix: "tasks-bucket/",
      enforceSSL: true,
    });

    // DynamoDB table for tracking task instruction sets
    const flowsTable = new dynamodb.Table(this, "TasksTable", {
      tableName: "TaskTable",
      partitionKey: { name: "task_id", type: dynamodb.AttributeType.STRING },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      stream: dynamodb.StreamViewType.NEW_IMAGE, // Enable DynamoDB Streams
    });

    const myKnowledgeBase = new KbConstruct(this, 'FlowDiscoveryKB', {
      accessLogsBucket,
    });

    // Lambda function for flow discovery agent which identifies flow instruction sets
    const flowDiscoveryAgent = this.createPythonLambda(
      "FlowDiscoveryAgent",
      "../../lambda/flow-discovery-agent",
      {
        FLOW_TABLE_NAME: flowsTable.tableName,
        TASKS_BUCKET: tasksBucket.bucketName,
        KNOWLEDGE_BASE_ID: myKnowledgeBase.knowledgeBaseId,
        KNOWLEDGE_BASE_REGION: cdk.Stack.of(this).region,
        BEDROCK_REGION: cdk.Stack.of(this).region
      },
      cdk.Duration.minutes(15) // Longer timeout for Amazon Bedrock calls
    );

    tasksBucket.grantReadWrite(flowDiscoveryAgent)

    flowDiscoveryAgent.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'bedrock:Retrieve',
          'bedrock:RetrieveAndGenerate',
        ],
        resources: [
          myKnowledgeBase.knowledgeBaseArn,
          `${myKnowledgeBase.knowledgeBaseArn}/*`,
        ]
      })
    );

    flowDiscoveryAgent.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          'bedrock:InvokeModel',
        ],
        resources: [
          'arn:aws:bedrock:*::foundation-model/anthropic.claude-haiku-4-5-20251001-v1:0',
          `arn:aws:bedrock:us-east-1:${cdk.Stack.of(this).account}:inference-profile/us.anthropic.claude-haiku-4-5-20251001-v1:0`,
        ]
      })
    );

    // Grant Lambda permissions
    flowsTable.grantReadWriteData(flowDiscoveryAgent);
    // DynamoDB access is already scoped via flowsTable.grantReadWriteData() above.
    // S3 access is already scoped via tasksBucket.grantReadWrite() above.

    // S3 bucket to store logs from Nova Act runs and aggregated metrics about runs
    const flowTestResultsBucket = new s3.Bucket(this, "FlowTestResultsBucket", {
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
      serverAccessLogsBucket: accessLogsBucket,
      serverAccessLogsPrefix: "flow-test-results/",
      enforceSSL: true,
    });

    // ========================================================================
    // NEW: Flow Results Analysis Pipeline
    // ========================================================================

    // DynamoDB table for storing individual flow results (raw data)
    const flowResultsTable = new dynamodb.Table(this, "FlowResultsTable", {
      tableName: "FlowResults",
      partitionKey: { name: "task_id", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "flow_id", type: dynamodb.AttributeType.STRING },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      stream: dynamodb.StreamViewType.NEW_IMAGE,
    });

    // DynamoDB table for storing pre-computed aggregate statistics
    const aggregateStatsTable = new dynamodb.Table(this, "AggregateStatsTable", {
      tableName: "AggregateStats",
      partitionKey: { name: "stat_type", type: dynamodb.AttributeType.STRING },
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    // Lambda: FlowIndexer - triggered by S3 events, writes to FlowResults
    const flowIndexer = this.createPythonLambda(
      "FlowIndexer",
      "../../lambda/flow-indexer",
      {
        FLOW_RESULTS_TABLE: flowResultsTable.tableName,
        RESULTS_BUCKET: flowTestResultsBucket.bucketName,
      },
      cdk.Duration.seconds(30)
    );

    // Grant FlowIndexer permissions
    flowTestResultsBucket.grantRead(flowIndexer);
    flowResultsTable.grantWriteData(flowIndexer);

    // S3 event notification to trigger FlowIndexer on new JSON files in flows/ prefix
    flowTestResultsBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(flowIndexer),
      {
        prefix: "flows/",
        suffix: ".json",
      }
    );

    // Lambda: StatsCalculator - triggered by DynamoDB stream, updates AggregateStats
    const statsCalculator = this.createPythonLambda(
      "StatsCalculator",
      "../../lambda/stats-calculator",
      {
        AGGREGATE_STATS_TABLE: aggregateStatsTable.tableName,
      },
      cdk.Duration.seconds(30)
    );

    // Grant StatsCalculator permissions
    aggregateStatsTable.grantReadWriteData(statsCalculator);

    // DynamoDB Stream trigger for StatsCalculator
    statsCalculator.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          "dynamodb:GetRecords",
          "dynamodb:GetShardIterator",
          "dynamodb:DescribeStream",
          "dynamodb:ListStreams",
        ],
        resources: [`${flowResultsTable.tableArn}/stream/*`],
      })
    );

    new lambda.EventSourceMapping(this, "StatsCalculatorEventMapping", {
      target: statsCalculator,
      eventSourceArn: flowResultsTable.tableStreamArn!,
      startingPosition: lambda.StartingPosition.LATEST,
      batchSize: 10,
      maxBatchingWindow: cdk.Duration.seconds(5),
      retryAttempts: 3,
    });

    // Lambda: ApiHandler - stub for now, will be implemented later
    const apiHandler = this.createPythonLambda(
      "ApiHandler",
      "../../lambda/api-handler",
      {
        FLOW_RESULTS_TABLE: flowResultsTable.tableName,
        AGGREGATE_STATS_TABLE: aggregateStatsTable.tableName,
      },
      cdk.Duration.seconds(30)
    );

    // Grant ApiHandler read permissions
    flowResultsTable.grantReadData(apiHandler);
    aggregateStatsTable.grantReadData(apiHandler);

    const { ecsCluster, ActTaskDef, ecsTaskSecurityGroup } =
      this.createEcsResources(
        this.vpc,
        flowsTable.tableName,
        flowTestResultsBucket.bucketName
      );

    const wsService = this.createContainerDefinition(
      ecsCluster,
      ActTaskDef,
      flowsTable,
      flowTestResultsBucket
    );

    // Create Lambda to spawn ECS tasks based on DynamoDB entries
    const taskSpawner = this.createPythonLambda(
      "TaskSpawner",
      "../../lambda/spawn-act-tasks",
      {
        ECS_CLUSTER: ecsCluster.clusterName,
        TASK_DEFINITION: ActTaskDef.taskDefinitionArn,
        SUBNET_IDS: this.vpc.privateSubnets
          .map((subnet) => subnet.subnetId)
          .join(","),
        RESULTS_BUCKET: flowTestResultsBucket.bucketName,
        FLOW_TABLE_NAME: flowsTable.tableName,
        TASK_SECURITY_GROUP: ecsTaskSecurityGroup.securityGroupId,
      }
    );

    // Grant permissions to the TaskSpawner Lambda to run ECS tasks
    taskSpawner.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ecs:RunTask"],
        resources: [ActTaskDef.taskDefinitionArn],
      })
    );
    taskSpawner.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["ecs:DescribeTasks"],
        resources: [`arn:aws:ecs:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:task/${ecsCluster.clusterName}/*`],
      })
    );

    // Grant permission to pass the ECS task and execution roles
    taskSpawner.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: ["iam:PassRole"],
        resources: [
          ActTaskDef.taskRole.roleArn,
          ActTaskDef.executionRole!.roleArn,
        ],
      })
    );

    // Grant DynamoDB read permissions to the TaskSpawner
    flowsTable.grantReadData(taskSpawner);

    // Grant DynamoDB stream permissions to the TaskSpawner
    taskSpawner.addToRolePolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          "dynamodb:GetRecords",
          "dynamodb:GetShardIterator",
          "dynamodb:DescribeStream",
          "dynamodb:ListStreams",
        ],
        resources: [`${flowsTable.tableArn}/stream/*`],
      })
    );

    // Create event source mapping to trigger Lambda on DynamoDB updates
    // Set batch size to 1 since each task now generates multiple flows
    new lambda.EventSourceMapping(this, "TaskSpawnerEventMapping", {
      target: taskSpawner,
      eventSourceArn: flowsTable.tableStreamArn!,
      startingPosition: lambda.StartingPosition.LATEST,
      batchSize: 1, // Process 1 task at a time since each task generates multiple flows
      retryAttempts: 3,
      maxBatchingWindow: cdk.Duration.seconds(5), // Reduced batching window since we're processing 1 at a time
    });

    // Create Cognito User Pool for authentication
    this.userPool = this.createUserPool();
    this.userPoolClient = this.createUserPoolClient(this.userPool);
    this.identityPool = this.createIdentityPool(this.userPool, this.userPoolClient);

    // Create API Gateway with Cognito authorizer
    this.api = this.createApiGateway(flowResultsTable, aggregateStatsTable, apiHandler, this.userPool);

    // Output connection details for local frontend development
    new cdk.CfnOutput(this, "ApiUrl", {
      value: this.api.url,
      description: "API Gateway URL",
    });

    new cdk.CfnOutput(this, "UserPoolId", {
      value: this.userPool.userPoolId,
      description: "Cognito User Pool ID",
    });

    new cdk.CfnOutput(this, "UserPoolClientId", {
      value: this.userPoolClient.userPoolClientId,
      description: "Cognito User Pool Client ID",
    });


    new cdk.CfnOutput(this, "TasksBucketName", {
      value: tasksBucket.bucketName,
      description: "S3 bucket for uploading tasks.json",
    });

    new cdk.CfnOutput(this, "FlowDiscoveryAgentName", {
      value: flowDiscoveryAgent.functionName,
      description: "Lambda function that generates flow instructions from tasks.json",
    });

    new cdk.CfnOutput(this, "FlowTestResultsBucketName", {
      value: flowTestResultsBucket.bucketName,
      description: "S3 bucket for Nova Act test results",
    });

    // --- cdk-nag suppressions ---

    // IAM4: AWS managed policies (AWSLambdaBasicExecutionRole, AmazonECSTaskExecutionRolePolicy)
    // are standard practice for Lambda/ECS execution roles
    NagSuppressions.addStackSuppressions(this, [
      {
        id: 'AwsSolutions-IAM4',
        reason: 'AWS managed execution role policies (AWSLambdaBasicExecutionRole, AmazonECSTaskExecutionRolePolicy) are standard and appropriately scoped for their services',
      },
    ]);

    // IAM5: Wildcard permissions generated by CDK grant helpers (grantRead, grantReadWrite, etc.)
    // are scoped to specific bucket/table ARNs. Sub-resource wildcards (stream/*, index/*, bucket/*)
    // are required because these resource names are dynamic.
    NagSuppressions.addStackSuppressions(this, [
      {
        id: 'AwsSolutions-IAM5',
        reason: 'Wildcard permissions are either CDK grant helper patterns scoped to specific resources, sub-resource wildcards (streams/indexes/objects) required for dynamic names, or services that do not support resource-level permissions (Nova Act)',
      },
    ]);

    NagSuppressions.addStackSuppressions(this, [
      {
        id: 'AwsSolutions-L1',
        reason: 'Python 3.14 is the latest available Lambda runtime; CDK-generated custom resource Lambdas use an older runtime outside our control',
      },
      {
        id: 'AwsSolutions-ECS2',
        reason: 'Environment variables contain only non-secret resource identifiers (table names, bucket names, region)',
      },
      {
        id: 'AwsSolutions-COG8',
        reason: 'Cognito Plus tier is not required for this demo sample solution',
      },
      {
        id: 'AwsSolutions-COG2',
        reason: 'MFA is not required for this demo sample solution',
      },
      {
        id: 'AwsSolutions-APIG2',
        reason: 'Request validation is performed in the Lambda handler',
      },
      {
        id: 'AwsSolutions-DDB3',
        reason: 'Point-in-time recovery is not needed for ephemeral test data',
      },
      {
        id: 'CdkNagValidationFailure',
        reason: 'Security group ingress rule references VPC CIDR via intrinsic function which cdk-nag cannot resolve at synth time',
      },
    ]);
  }

  /*
  CreateVpc()
  - creates a VPC with 2 subnets of type PRIVATE_WITH_EGRESS
  - also creates 2 nat gateways
  */
  private createVpc(): ec2.Vpc {
    const vpc = new ec2.Vpc(this, "UXFlowVpc", {
      maxAzs: 2,
      natGateways: 2, // One NAT gateway per AZ for high availability
      subnetConfiguration: [
        {
          cidrMask: 24,
          name: "Private",
          subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
        },
        {
          cidrMask: 24,
          name: "Public-NAT",
          subnetType: ec2.SubnetType.PUBLIC,
        },
      ],
    });

    vpc.addFlowLog("FlowLog");

    // Create a security group for VPC endpoints
    const endpointSecurityGroup = new ec2.SecurityGroup(
      this,
      "EndpointSecurityGroup",
      {
        vpc,
        description: "Security group for VPC endpoints",
        allowAllOutbound: true,
      }
    );

    // Allow inbound HTTPS from anywhere within the VPC
    endpointSecurityGroup.addIngressRule(
      ec2.Peer.ipv4(vpc.vpcCidrBlock),
      ec2.Port.tcp(443),
      "Allow HTTPS from within VPC"
    );

    // Add VPC endpoints for ECR and S3

    // ECR API endpoint
    new ec2.InterfaceVpcEndpoint(this, "EcrApiEndpoint", {
      vpc,
      service: ec2.InterfaceVpcEndpointAwsService.ECR,
      privateDnsEnabled: true,
      subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [endpointSecurityGroup],
    });

    // ECR Docker endpoint
    new ec2.InterfaceVpcEndpoint(this, "EcrDockerEndpoint", {
      vpc,
      service: ec2.InterfaceVpcEndpointAwsService.ECR_DOCKER,
      privateDnsEnabled: true,
      subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [endpointSecurityGroup],
    });

    // CloudWatch Logs endpoint
    new ec2.InterfaceVpcEndpoint(this, "CloudWatchLogsEndpoint", {
      vpc,
      service: ec2.InterfaceVpcEndpointAwsService.CLOUDWATCH_LOGS,
      privateDnsEnabled: true,
      subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [endpointSecurityGroup],
    });

    // SSM endpoint (for parameter store)
    new ec2.InterfaceVpcEndpoint(this, "SsmEndpoint", {
      vpc,
      service: ec2.InterfaceVpcEndpointAwsService.SSM,
      privateDnsEnabled: true,
      subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [endpointSecurityGroup],
    });

    // STS endpoint (for assuming roles)
    new ec2.InterfaceVpcEndpoint(this, "StsEndpoint", {
      vpc,
      service: ec2.InterfaceVpcEndpointAwsService.STS,
      privateDnsEnabled: true,
      subnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [endpointSecurityGroup],
    });

    // DynamoDB endpoint
    new ec2.GatewayVpcEndpoint(this, "DynamoDbEndpoint", {
      vpc,
      service: ec2.GatewayVpcEndpointAwsService.DYNAMODB,
    });

    // S3 gateway endpoint
    new ec2.GatewayVpcEndpoint(this, "S3Endpoint", {
      vpc,
      service: ec2.GatewayVpcEndpointAwsService.S3,
    });

    return vpc;
  }

  /*
  Factory function for containerized lambda functions
  */
 private createContainerLambda(
    functionName: string,
    codeSrc: string,
    environment?: { [key: string]: string }
  ): lambda.Function {
    return new lambda.Function(this, functionName, {
      code: lambda.Code.fromAssetImage(path.join(__dirname, codeSrc)),
      handler: lambda.Handler.FROM_IMAGE,
      runtime: lambda.Runtime.FROM_IMAGE,
      timeout: cdk.Duration.minutes(10),
      memorySize: 1024,
      environment: environment,
    });
  }

  /*
  Factory function for non-containerized Python lambda functions
  */
  private createPythonLambda(
    functionName: string,
    codeSrc: string,
    environment?: { [key: string]: string },
    timeout?: cdk.Duration
  ): lambda.Function {
    return new lambda.Function(this, functionName, {
      code: lambda.Code.fromAsset(path.join(__dirname, codeSrc)),
      handler: "index.handler",
      runtime: lambda.Runtime.PYTHON_3_14,
      timeout: timeout || cdk.Duration.minutes(1),
      memorySize: 1024,
      environment: environment,
    });
  }

  createEcsResources(
    vpc: ec2.IVpc,
    dynamoDbTableName: string,
    s3BucketName: string
  ) {
    const ecsCluster = new ecs.Cluster(this, "WebsocketCluster", {
      vpc: vpc,
      containerInsights: true,
    });

    // Create a security group for ECS tasks
    const ecsTaskSecurityGroup = new ec2.SecurityGroup(
      this,
      "EcsTaskSecurityGroup",
      {
        vpc,
        description: "Security group for ECS tasks",
        allowAllOutbound: true,
      }
    );

    // Create task role - this is used by the container during execution
    const taskRole = new iam.Role(this, "WebsocketTaskRole", {
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
    });

    // Create execution role - this is used by ECS to pull images, write logs, etc.
    const executionRole = new iam.Role(this, "WebsocketExecutionRole", {
      assumedBy: new iam.ServicePrincipal("ecs-tasks.amazonaws.com"),
    });

    // Add managed policies to the execution role
    executionRole.addManagedPolicy(
      iam.ManagedPolicy.fromAwsManagedPolicyName(
        "service-role/AmazonECSTaskExecutionRolePolicy"
      )
    );


    const dynamoDbReadPolicy = new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: [
        "dynamodb:GetItem",
        "dynamodb:BatchGetItem",
        "dynamodb:Scan",
        "dynamodb:Query",
        "dynamodb:PutItem",
        "dynamodb:UpdateItem",
        "dynamodb:DeleteItem",
      ],
      resources: [
        `arn:aws:dynamodb:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:table/${dynamoDbTableName}`,
        `arn:aws:dynamodb:${cdk.Stack.of(this).region}:${cdk.Stack.of(this).account}:table/${dynamoDbTableName}/index/*`,
      ],
    });

    const s3Policy = new iam.PolicyStatement({
      effect: iam.Effect.ALLOW,
      actions: ["s3:GetObject", "s3:PutObject", "s3:ListBucket"],
      resources: [
        `arn:aws:s3:::${s3BucketName}`,
        `arn:aws:s3:::${s3BucketName}/*`,
      ],
    });

    taskRole.addToPolicy(dynamoDbReadPolicy);
    taskRole.addToPolicy(s3Policy);

    // Add Amazon Bedrock permissions for Nova Act
    taskRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          "bedrock:InvokeModel",
          "bedrock:InvokeModelWithResponseStream"
        ],
        resources: [
          `arn:aws:bedrock:${cdk.Stack.of(this).region}::foundation-model/us.amazon.nova-act-v1:0`,
          `arn:aws:bedrock:*::foundation-model/us.amazon.nova-act-v1:0`
        ],
      })
    );

    // Add Nova Act workflow run permissions - ECS task creates workflows and executes them
    taskRole.addToPolicy(
      new iam.PolicyStatement({
        effect: iam.Effect.ALLOW,
        actions: [
          "nova-act:CreateWorkflowDefinition",  // ECS creates workflow definitions now
          "nova-act:GetWorkflowDefinition",
          "nova-act:CreateWorkflowRun",
          "nova-act:GetWorkflowRun",
          "nova-act:UpdateWorkflowRun",
          "nova-act:ListWorkflowRuns",
          "nova-act:CreateSession",
          "nova-act:ListSessions",
          "nova-act:CreateAct",  // THIS IS THE KEY ONE - creates Act operations
          "nova-act:UpdateAct",
          "nova-act:ListActs",
          "nova-act:InvokeActStep"
        ],
        resources: ["*"],
      })
    );

    const ActTaskDef = new ecs.FargateTaskDefinition(this, "ActTaskDef", {
      memoryLimitMiB: 32768,
      cpu: 16384,
      taskRole,
      executionRole, // Add the execution role to the task definition
      ephemeralStorageGiB: 30,
      runtimePlatform: {
        cpuArchitecture: ecs.CpuArchitecture.ARM64,
        operatingSystemFamily: ecs.OperatingSystemFamily.LINUX,
      },
    });

    return { ecsCluster, ActTaskDef, ecsTaskSecurityGroup };
  }

  createContainerDefinition(
    ecsCluster: ecs.Cluster,
    wsTaskDef: ecs.TaskDefinition,
    flowsTable: dynamodb.Table,
    flowTestResultsBucket: s3.IBucket
  ): ecs.ContainerDefinition {
    wsTaskDef.addContainer("ActContainer", {
      image: ecs.ContainerImage.fromAsset(
        path.join(__dirname, "../../ecs/ecs_act_headless"),
        {
          buildArgs: {},
          platform: ecr.Platform.LINUX_ARM64,
        }
      ),
      logging: ecs.LogDrivers.awsLogs({ streamPrefix: "NovaAct" }),
      environment: {
        NODE_ENV: "production",
        PORT: "80",
        FLOW_TABLE_NAME: flowsTable.tableName,
        RESULTS_BUCKET: flowTestResultsBucket.bucketName,
        AWS_REGION: cdk.Stack.of(this).region,
      },
      portMappings: [
        {
          containerPort: 80,
        },
      ],
    });

    // Return the container definition
    return wsTaskDef.findContainer("ActContainer")!;
  }

  /*
  Create Cognito User Pool for authentication
  */
  private createUserPool(): cognito.UserPool {
    return new cognito.UserPool(this, "UXFlowUserPool", {
      userPoolName: "ux-flow-test-user-pool",
      selfSignUpEnabled: true,
      signInAliases: {
        email: true,
      },
      autoVerify: {
        email: true,
      },
      standardAttributes: {
        email: {
          required: true,
          mutable: true,
        },
      },
      passwordPolicy: {
        minLength: 8,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
      },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });
  }

  /*
  Create Cognito User Pool Client
  */
  private createUserPoolClient(userPool: cognito.UserPool): cognito.UserPoolClient {
    return new cognito.UserPoolClient(this, "UXFlowUserPoolClient", {
      userPool,
      userPoolClientName: "ux-flow-test-client",
      generateSecret: false,
      authFlows: {
        userPassword: true,
        userSrp: true,
      },
      oAuth: {
        flows: {
          authorizationCodeGrant: true,
        },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL, cognito.OAuthScope.PROFILE],
      },
    });
  }

  /*
  Create Cognito Identity Pool
  */
  private createIdentityPool(
    userPool: cognito.UserPool,
    userPoolClient: cognito.UserPoolClient
  ): cognito.CfnIdentityPool {
    return new cognito.CfnIdentityPool(this, "UXFlowIdentityPool", {
      identityPoolName: "ux-flow-test-identity-pool",
      allowUnauthenticatedIdentities: false,
      cognitoIdentityProviders: [
        {
          clientId: userPoolClient.userPoolClientId,
          providerName: userPool.userPoolProviderName,
        },
      ],
    });
  }

  /*
  Create API Gateway with Lambda integrations
  */
  private createApiGateway(
    flowResultsTable: dynamodb.Table,
    aggregateStatsTable: dynamodb.Table,
    apiHandler: lambda.Function,
    userPool: cognito.UserPool
  ): apigateway.RestApi {
    const apiLogGroup = new logs.LogGroup(this, "ApiAccessLogs", {
      retention: logs.RetentionDays.ONE_MONTH,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const api = new apigateway.RestApi(this, "UXFlowApi", {
      restApiName: "UX Flow Test API",
      description: "API for UX Flow Test Dashboard",
      deployOptions: {
        stageName: "prod",
        description: `Deployed at ${new Date().toISOString()}`,
        accessLogDestination: new apigateway.LogGroupLogDestination(apiLogGroup),
        accessLogFormat: apigateway.AccessLogFormat.jsonWithStandardFields(),
        loggingLevel: apigateway.MethodLoggingLevel.INFO,
      },
      defaultCorsPreflightOptions: {
        allowOrigins: apigateway.Cors.ALL_ORIGINS,
        allowMethods: apigateway.Cors.ALL_METHODS,
        allowHeaders: [
          "Content-Type",
          "X-Amz-Date",
          "Authorization",
          "X-Api-Key",
          "X-Amz-Security-Token",
        ],
      },
    });

    // Cognito authorizer — requires a valid JWT in the Authorization header
    const authorizer = new apigateway.CognitoUserPoolsAuthorizer(this, "ApiCognitoAuthorizer", {
      cognitoUserPools: [userPool],
      identitySource: "method.request.header.Authorization",
    });

    const authMethodOptions: apigateway.MethodOptions = {
      authorizer,
      authorizationType: apigateway.AuthorizationType.COGNITO,
    };

    // Create API resources and methods using the api handler for all endpoints
    const integration = new apigateway.LambdaIntegration(apiHandler);

    const flowsResource = api.root.addResource("flows");
    flowsResource.addMethod("GET", integration, authMethodOptions);
    flowsResource.addMethod("POST", integration, authMethodOptions);

    // /flows/{task_id}/{flow_id} — single flow detail
    const flowTaskResource = flowsResource.addResource("{task_id}");
    const flowDetailResource = flowTaskResource.addResource("{flow_id}");
    flowDetailResource.addMethod("GET", integration, authMethodOptions);

    // /stats — lightweight aggregate stats
    const statsResource = api.root.addResource("stats");
    statsResource.addMethod("GET", integration, authMethodOptions);

    // /tasks — task-level summary
    const tasksResource = api.root.addResource("tasks");
    tasksResource.addMethod("GET", integration, authMethodOptions);

    // /errors — failed flows with optional error_type filter
    const errorsResource = api.root.addResource("errors");
    errorsResource.addMethod("GET", integration, authMethodOptions);

    const resultsResource = api.root.addResource("results");
    resultsResource.addMethod("GET", integration, authMethodOptions);
    resultsResource.addMethod("POST", integration, authMethodOptions);

    // WAF WebACL with AWS managed rule sets
    const webAcl = new wafv2.CfnWebACL(this, "ApiWebAcl", {
      defaultAction: { allow: {} },
      scope: "REGIONAL",
      visibilityConfig: {
        cloudWatchMetricsEnabled: true,
        metricName: "UXFlowApiWebAcl",
        sampledRequestsEnabled: true,
      },
      rules: [
        {
          name: "AWSManagedRulesCommonRuleSet",
          priority: 1,
          overrideAction: { none: {} },
          statement: {
            managedRuleGroupStatement: {
              vendorName: "AWS",
              name: "AWSManagedRulesCommonRuleSet",
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: "AWSManagedRulesCommonRuleSet",
            sampledRequestsEnabled: true,
          },
        },
        {
          name: "AWSManagedRulesKnownBadInputsRuleSet",
          priority: 2,
          overrideAction: { none: {} },
          statement: {
            managedRuleGroupStatement: {
              vendorName: "AWS",
              name: "AWSManagedRulesKnownBadInputsRuleSet",
            },
          },
          visibilityConfig: {
            cloudWatchMetricsEnabled: true,
            metricName: "AWSManagedRulesKnownBadInputsRuleSet",
            sampledRequestsEnabled: true,
          },
        },
      ],
    });

    new wafv2.CfnWebACLAssociation(this, "ApiWebAclAssociation", {
      resourceArn: api.deploymentStage.stageArn,
      webAclArn: webAcl.attrArn,
    });

    return api;
  }

}
