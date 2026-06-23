# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: MIT-0

import json
import os
import boto3
import logging
from decimal import Decimal

logger = logging.getLogger()
logger.setLevel(logging.INFO)

# Initialize AWS clients
ecs = boto3.client('ecs')
dynamodb = boto3.resource('dynamodb')

# Get environment variables
ECS_CLUSTER = os.environ['ECS_CLUSTER']
TASK_DEFINITION = os.environ['TASK_DEFINITION']
SUBNET_IDS = os.environ['SUBNET_IDS'].split(',')
RESULTS_BUCKET = os.environ['RESULTS_BUCKET']
FLOW_TABLE_NAME = os.environ['FLOW_TABLE_NAME']
AWS_REGION = os.environ.get('AWS_REGION', 'us-east-1')

# Helper class to convert Decimal to float for JSON serialization
class DecimalEncoder(json.JSONEncoder):
    def default(self, o):
        if isinstance(o, Decimal):
            return float(o)
        return super(DecimalEncoder, self).default(o)

def flatten_task_to_flows(task_data):
    """
    Convert a task with methods and granularities into individual flow objects.
    Creates unique workflow name per task, EXACTLY like test_locally.py
    """
    flows = []
    task_id = task_data.get('task_id')
    starting_url = task_data.get('starting_url', 'https://nova.amazon.com/act/gym/next-dot/')
    task_name = task_data.get('task_name', '')
    
    if not task_id:
        logger.error("Task data missing task_id")
        return flows
    
    workflow_name = f"ux-flow-{task_id}"[:40]
    
    methods = task_data.get('methods', [])
    
    for method in methods:
        method_name = method.get('method_name', '')
        granularities = method.get('granularities', [])
        
        for granularity in granularities:
            granularity_name = granularity.get('granularity_name', '')
            steps = granularity.get('steps', [])
            
            # Create a flow object that matches what ECS expects
            flow = {
                'flow_id': f"{task_id}_{method_name}_{granularity_name}",
                'task_id': task_id,
                'task_name': task_name,
                'method_name': method_name,
                'granularity_name': granularity_name,
                'starting_url': starting_url,
                'workflow_definition_name': workflow_name,
                'instructions': steps
            }
            flows.append(flow)
    
    return flows

def handler(event, context):
    """
    Lambda handler that processes DynamoDB Stream events, fetches complete task data,
    flattens it into flows, and passes batches to ECS tasks.
    """
    logger.info(f"Received event: {json.dumps(event)}")
    
    # Extract task IDs from the DynamoDB Stream event
    task_ids = []
    for record in event.get('Records', []):
        # Only process new items
        if record.get('eventName') == 'INSERT':
            # Extract the task_id from the new image
            if 'NewImage' in record.get('dynamodb', {}):
                new_image = record['dynamodb']['NewImage']
                if 'task_id' in new_image:
                    task_id = new_image['task_id']['S']
                    task_ids.append(task_id)
    
    if not task_ids:
        logger.info("No new task IDs to process")
        return
    
    logger.info(f"Processing task IDs: {task_ids}")
    
    # Fetch complete task data from DynamoDB and flatten to flows
    table = dynamodb.Table(FLOW_TABLE_NAME)
    all_flows = []
    
    for task_id in task_ids:
        try:
            response = table.get_item(Key={'task_id': task_id})
            if 'Item' in response:
                task_data = response['Item']
                
                flows = flatten_task_to_flows(task_data)
                all_flows.extend(flows)
                logger.info(f"Task {task_id} generated {len(flows)} flows")
            else:
                logger.warning(f"Task ID {task_id} not found in DynamoDB")
        except Exception as e:
            logger.error(f"Error fetching task data for {task_id}: {str(e)}")
    
    if not all_flows:
        logger.warning("No flows generated from the given task IDs")
        return
    
    # Group flows into batches of maximum 5
    batch_size = 5
    flow_batches = [all_flows[i:i + batch_size] for i in range(0, len(all_flows), batch_size)]
    
    logger.info(f"Created {len(flow_batches)} batches from {len(all_flows)} total flows")
    
    # Launch ECS tasks for each batch
    launched_tasks = []
    
    for batch_index, flow_batch in enumerate(flow_batches):
        try:
            # Serialize flow data to JSON
            flow_data_json = json.dumps(flow_batch, cls=DecimalEncoder)
            
            # Prepare network configuration
            network_config = {
                'awsvpcConfiguration': {
                    'subnets': SUBNET_IDS,
                    'assignPublicIp': 'DISABLED'
                }
            }
            
            # Add security group if provided
            if 'TASK_SECURITY_GROUP' in os.environ:
                network_config['awsvpcConfiguration']['securityGroups'] = [os.environ['TASK_SECURITY_GROUP']]
                logger.info(f"Using security group: {os.environ['TASK_SECURITY_GROUP']}")
            
            response = ecs.run_task(
                cluster=ECS_CLUSTER,
                taskDefinition=TASK_DEFINITION,
                count=1,
                launchType='FARGATE',
                networkConfiguration=network_config,
                overrides={
                    'containerOverrides': [
                        {
                            'name': 'ActContainer',
                            'environment': [
                                {
                                    'name': 'FLOW_DATA',
                                    'value': flow_data_json
                                },
                                {
                                    'name': 'BATCH_ID',
                                    'value': context.aws_request_id
                                },
                                {
                                    'name': 'BATCH_INDEX',
                                    'value': str(batch_index)
                                },
                                {
                                    'name': 'RESULTS_BUCKET',
                                    'value': RESULTS_BUCKET
                                }
                            ]
                        }
                    ]
                }
            )
            
            task_arn = response['tasks'][0]['taskArn']
            launched_tasks.append(task_arn)
            logger.info(f"Successfully launched ECS task {batch_index + 1}/{len(flow_batches)}: {task_arn}")
            
        except Exception as e:
            logger.error(f"Error launching ECS task for batch {batch_index}: {str(e)}")
            # Continue with other batches even if one fails
            continue
    
    return {
        'statusCode': 200,
        'body': json.dumps({
            'message': f'Successfully launched {len(launched_tasks)} ECS tasks for {len(all_flows)} flows',
            'taskArns': launched_tasks,
            'totalBatches': len(flow_batches)
        })
    }