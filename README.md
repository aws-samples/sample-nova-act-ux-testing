# Nova Act UX Flow Testing

Automated UX flow testing at scale using [Amazon Nova Act](https://aws.amazon.com/nova/act/).

UX testing evaluates how easily users can navigate digital interfaces to complete tasks — finding products, creating accounts, completing purchases. Unlike QA testing that targets functional bugs, UX testing examines user workflows to identify navigation friction and interface elements that impact satisfaction.

The problem: manual testing doesn't scale (testers can only cover critical paths, leaving edge cases unexplored), and traditional automation relies on hard-coded scripts that break whenever interfaces change. Nova Act solves this by using visual understanding to navigate UIs — tests adapt to interface changes without maintenance overhead, enabling comprehensive coverage across diverse user journeys.

## Features

- Generates test scenarios from documentation using Amazon Bedrock Knowledge Bases
- Executes user flows in parallel via ECS tasks that scale with demand
- Records video, step-by-step HTML traces, and JSON call logs for every session
- Analyzes results automatically — usability scores, discoverability scores, failure patterns
- AI-powered improvement tips via Amazon Bedrock (Claude)
- React dashboard for viewing analytics and results

## Architecture

![Architecture Diagram](diagrams/nova_act_ux.png)

### Documentation Processing Layer

- **S3 Bucket** — stores site docs and flow testing documentation
- **Amazon Bedrock Knowledge Base** — indexes documentation for contextual test generation
- **Flow Discovery Agent Lambda** — uses KB + Amazon Bedrock model to generate flow instructions with multiple granularity levels

### Orchestration Layer

- **DynamoDB (Flows Table)** — stores task instruction sets; stream-enabled
- **Task Spawner Lambda** — triggered by DynamoDB stream, spawns one ECS task per new task entry
- Users can also write tasks directly to DynamoDB

### Execution Layer

- **ECS Fargate** — runs the Python container that drives Nova Act
- **Nova Act** — executes the flows, produces HTML traces, JSON logs, and .webm video recordings
- Results are uploaded to S3

### Analysis Layer

- **Parse Results Lambda** — triggered by S3 events on new JSON files in `flows/`, writes parsed results to DynamoDB (FlowResults table)
- **Result Analyzer Lambda** — triggered by DynamoDB stream from FlowResults, compiles stats into the final results table (AggregateStats)

### User Interface

- **API Gateway + Lambda** — reads from the final results table, secured with Cognito
- **React Dashboard** — runs locally, connects to the deployed API

## Prerequisites

- AWS Account with permissions for Amazon Bedrock, Nova Act, ECS, Lambda, DynamoDB, S3, OpenSearch, Cognito
- AWS CLI configured
- AWS CDK (`2.256.1` or later)
- Docker Engine or Docker Desktop
- Node.js and npm
- Python 3.10+

## Project Structure

```
nova-act-ux-blog/
├── cdk/                       # CDK infrastructure (TypeScript)
├── lambda/
│   ├── flow-discovery-agent/  # Generates flow instructions from docs
│   ├── spawn-act-tasks/       # Spawns ECS tasks from DDB stream
│   ├── flow-indexer/          # Parses S3 results into DynamoDB
│   ├── stats-calculator/      # Compiles stats from raw results
│   └── flow-analyzer/         # API backend for dashboard
├── ecs/
│   └── ecs_act_headless/      # Nova Act Python container
├── frontend/                  # React dashboard (Vite)
└── scripts/                   # Utility scripts
```

## Deployment

```bash
cd cdk
npm install
npx cdk deploy
```

This deploys: Amazon VPC, DynamoDB tables, Lambda functions, ECS cluster, S3 buckets, API Gateway, and Cognito user pool.

Stack outputs you'll need:

| Output | Used for |
|--------|----------|
| `TasksBucketName` | Uploading tasks.json |
| `FlowTestResultsBucketName` | Where results land |
| `FlowDiscoveryAgentName` | Lambda to invoke for flow generation |
| `ApiUrl` | Dashboard API endpoint |
| `UserPoolId` | Cognito auth |
| `UserPoolClientId` | Cognito auth |

### Running a Test

#### Upload documentation to S3 and sync Knowledge Base
1. In the AWS Console, navigate to **S3**
2. Find the Knowledge Base bucket
3. Upload your documentation (you can use the provided sample `sampleDoc/nova_gym_user_guide.pdf`)
4. Navigate to **Amazon Bedrock** and select `Knowledge Bases` under **Build**
5. Find and click on your Knowledge Base
6. Under Data source, you should see the Knowledge Base bucket listed
7. Check it and click `Sync`

#### Upload the tasks file and trigger the Lambda function
1. Navigate to **S3**
2. Upload a `tasks.json` to the tasks bucket (`TasksBucketName` output). We have provided a sample tasks file that works with the sample documentation in the Nova Gym application (`sampleDoc/tasks.json`)
```json
{
  "tasks": [
    {
      "task_name": "space_travel_booking",
      "starting_url": "https://nova.amazon.com/act/gym/next-dot/",
      "methods": [
        {
          "method_name": "explore_destinations",
          "description": "Explore Destinations, view details for Wolf 1061c, and select book departure"
        }
      ]
    }
  ]
}
```

3. Navigate to **Lambda** 
4. Locate the Flow Discovery Agent Lambda function (`FlowDiscoveryAgentName` output) and click on it
5. Select the  **Test** tab
6. *Create new event*, name the event (e.g. *test*), leave everything else as is
7. Click the `Test` button. This function will generate flow instructions. As tasks are written to DynamoDB, ECS processing starts automatically.
8. Monitor progress in CloudWatch Logs, ECS console, and the S3 results bucket.

## Create a User in the User Pool

You will need to create a user in the user pool for you to log into the application.
1. Navigate to Cognito in the AWS console
2. Find the user pool you created under `User Pools` and click into it
3. Under `User Management` click on `Users` and `Create user`
4. Enter your email address, mark email as verified, and set a password
5. Click `Create user`

If at login you are requested to set a new password, you can run the following command from your terminal:
```
aws cognito-idp admin-set-user-password \
  --user-pool-id <YOUR_USER_POOL_ID> \
  --username <EMAIL> \
  --password <NEW_PASSWORD> \
  --permanent
``` 

## Running the Dashboard Locally

After deploying, create the file `frontend/.env` with values from your stack outputs:

```
VITE_API_URL=<ApiUrl output>
VITE_USER_POOL_ID=<UserPoolId output>
VITE_USER_POOL_CLIENT_ID=<UserPoolClientId output>
```

Then:

```bash
cd frontend
npm install
npm run dev
```

Open http://localhost:3000 and sign in with the Cognito user pool created by the stack.

## Customization

### Task Processing

The system processes one task at a time from DynamoDB streams. Each task contains multiple flows processed in parallel within the ECS container. Modify `batchSize` in the `TaskSpawnerEventMapping` in `cdk/lib/ux-flow-test-stack.ts`.

### ECS Task Size

Default: 32 GB memory, 16 vCPUs (ARM64), 30 GB ephemeral storage. Adjust in the `ActTaskDef` definition in `cdk/lib/ux-flow-test-stack.ts`.

### Flow Processing Logic

Modify the `process_flow` function in `ecs/ecs_act_headless/app.py`.

## Cleanup

```bash
cd cdk
npx cdk destroy
```

This deletes all resources including S3 buckets, DynamoDB tables, Lambda functions, and the ECS cluster. Back up test results first.

## License

This library is licensed under the MIT-0 License. See the [LICENSE](LICENSE) file.
