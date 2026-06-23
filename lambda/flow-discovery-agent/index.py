# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: MIT-0

import boto3
import json
import uuid
import os
import logging

# Configure logging
logger = logging.getLogger()
logger.setLevel(logging.INFO)

def handler(event, context):
    """Lambda handler for flow discovery agent"""
    logger.info('Flow Discovery Agent started')
    
    # Get configuration from environment variables
    MODEL_ID = 'us.anthropic.claude-haiku-4-5-20251001-v1:0'  # Cross-region inference profile for Haiku 4.5
    TASKS_BUCKET = os.environ.get('TASKS_BUCKET', 'nova-act-ui-tester-tasks-input')
    KNOWLEDGE_BASE_ID = os.environ.get('KNOWLEDGE_BASE_ID')
    if not KNOWLEDGE_BASE_ID:
        logger.error('KNOWLEDGE_BASE_ID environment variable not set')
        return {
            'statusCode': 500,
            'body': json.dumps({'error': 'KNOWLEDGE_BASE_ID not configured'})
        }
    KNOWLEDGE_BASE_REGION = os.environ.get('KNOWLEDGE_BASE_REGION', 'us-east-2')
    BEDROCK_REGION = os.environ.get('BEDROCK_REGION', 'us-east-1')
    TABLE_NAME = os.environ.get('FLOW_TABLE_NAME', 'TaskTable')
    
    logger.info(f'Configuration: Bucket={TASKS_BUCKET}, KB={KNOWLEDGE_BASE_ID}, Table={TABLE_NAME}')
    logger.info(f'Regions: KB Region={KNOWLEDGE_BASE_REGION}, Amazon Bedrock Region={BEDROCK_REGION}')
    
    # Initialize AWS clients with appropriate regions
    s3 = boto3.client('s3')
    bedrock_agent = boto3.client('bedrock-agent-runtime', region_name=KNOWLEDGE_BASE_REGION)  # Amazon Bedrock Agents runtime
    bedrock_runtime = boto3.client('bedrock-runtime', region_name=BEDROCK_REGION)  # Amazon Bedrock runtime
    dynamodb = boto3.client('dynamodb')
    
    try:
        # Read tasks from S3
        logger.info(f'Reading tasks from s3://{TASKS_BUCKET}/tasks.json')
        response = s3.get_object(Bucket=TASKS_BUCKET, Key='tasks.json')
        data = json.loads(response['Body'].read())
        tasks = data['tasks']
        logger.info(f'Found {len(tasks)} tasks to process')
    except Exception as e:
        logger.error(f'Error reading tasks from S3: {str(e)}')
        return {
            'statusCode': 500,
            'body': json.dumps({'error': 'Failed to read tasks from S3', 'message': str(e)})
        }

    processed_tasks = []
    
    for task in tasks:
        try:
            task_name = task['task_name']
            starting_url = task['starting_url']
            task_id = str(uuid.uuid4())
            
            logger.info(f'Processing task: {task_name} (ID: {task_id})')
            
            task_output = {
                "task_id": task_id,
                "task_name": task_name,
                "starting_url": starting_url,
                "methods": []
            }
        
            for method in task['methods']:
                method_name = method['method_name']
                description = method['description']
                
                logger.info(f'  Processing method: {method_name}')
                
                # Query knowledge base
                kb_query = f"{task_name} {description} {method_name}"
                kb_response = bedrock_agent.retrieve(
                    knowledgeBaseId=KNOWLEDGE_BASE_ID,
                    retrievalQuery={'text': kb_query}
                )
            
                # Extract retrieved text
                retrieved_text = ""
                retrieved_text = '\n'.join([
                    result['content']['text'] 
                    for result in kb_response['retrievalResults']
                ])
                logger.info(f'    Retrieved {len(kb_response["retrievalResults"])} results from KB')
            
                # Call Amazon Bedrock to generate steps
                prompt = f"""Context: {retrieved_text}
                Task Name: {task_name}
                Description: {description}
                Method: {method_name}
                Given the provided context, generate the detailed steps to complete this task.
                Be as specific as possible.
                Keep the steps concise.
                Return a list of strings with each string corresponding to a step.
                Do not say anything else.
                Example:
                ["Enter 'coffee maker' into the search box at the top of the page", "Click the magnifying glass icon to search", ...]
                """
                
                bedrock_response = bedrock_runtime.invoke_model(
                    modelId=MODEL_ID,
                    body=json.dumps({
                        'anthropic_version': 'bedrock-2023-05-31',
                        'max_tokens': 10000,
                        'messages': [{'role': 'user', 'content': prompt}]
                    })
                )
                
                result = json.loads(bedrock_response['body'].read())
                answer = result['content'][0]['text']
                logger.info(f'    Generated initial steps')

                # Second call to generate granularity levels
                granularity_prompt = f"""Given these detailed steps: {answer}
Generate 3 versions with different granularity levels:
- gran_1: Original detailed steps (most detail)
- gran_2: Medium granularity (combine some steps)
- gran_3: High-level steps (least detail)

Rules:
1. Each level of detail must contain the original specific endgoal task. Do not turn "search for a mouse..." into "search for an item". Someone reading the least detailed version should be able to complete the same task, just have less detailed steps.
2. Return ONLY valid JSON. No markdown, no code fences, no explanation."""

                granularity_response = bedrock_runtime.invoke_model(
                    modelId=MODEL_ID,
                    body=json.dumps({
                        'anthropic_version': 'bedrock-2023-05-31',
                        'max_tokens': 8192,
                        'system': 'You are a JSON API. Return only raw JSON with no markdown formatting. Your entire response must be parseable by json.loads().',
                        'messages': [
                            {'role': 'user', 'content': granularity_prompt},
                            {'role': 'assistant', 'content': '{"gran_1":'}
                        ]
                    })
                )
                
                granularity_result = json.loads(granularity_response['body'].read())
                granularity_answer = '{"gran_1":' + granularity_result['content'][0]['text']
                logger.info(f'    Generated granularity levels')

                # Parse granularity data and format
                granularity_data = json.loads(granularity_answer)
                
                method_data = {
                    "method_name": method_name,
                    "granularities": []
                }
                
                for gran_level in ['gran_1', 'gran_2', 'gran_3']:
                    steps = granularity_data.get(gran_level, [])
                    method_data["granularities"].append({
                        "granularity_name": gran_level,
                        "steps": steps
                    })
                
                task_output["methods"].append(method_data)
                logger.info(f'    Completed method: {method_name}')
                
            # Convert to DynamoDB format
            def to_dynamodb_item(obj):
                if isinstance(obj, dict):
                    return {'M': {k: to_dynamodb_item(v) for k, v in obj.items()}}
                elif isinstance(obj, str):
                    return {'S': obj}
                elif isinstance(obj, (int, float)):
                    return {'N': str(obj)}
                elif isinstance(obj, list):
                    return {'L': [to_dynamodb_item(item) for item in obj]}
                else:
                    return {'S': str(obj)}
            
            # Upload to DynamoDB
            logger.info(f'Saving task to DynamoDB: {task_id}')
            dynamodb.put_item(
                TableName=TABLE_NAME,
                Item=to_dynamodb_item(task_output)['M']
            )
            
            processed_tasks.append({
                'task_id': task_id,
                'task_name': task_name,
                'methods_count': len(task_output['methods'])
            })
            logger.info(f'Successfully processed task: {task_name}')
            
        except Exception as e:
            logger.error(f'Error processing task {task.get("task_name", "unknown")}: {str(e)}', exc_info=True)
            # Continue processing other tasks
            continue

    logger.info(f'Flow Discovery Agent completed. Processed {len(processed_tasks)} tasks')
    
    return {
        'statusCode': 200,
        'body': json.dumps({
            'message': 'Processing complete',
            'processed_tasks': processed_tasks,
            'total_tasks': len(tasks),
            'successful': len(processed_tasks)
        })
    }