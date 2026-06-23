# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: MIT-0

"""
FlowIndexer Lambda

Triggered by S3 events when new JSON files are created in flows/ prefix.
Parses results_summary.json (success) or error.json (failure) files
and writes flow data to the FlowResults DynamoDB table.
"""

import json
import os
import boto3
import logging
from datetime import datetime
from decimal import Decimal
from urllib.parse import unquote_plus

logger = logging.getLogger()
logger.setLevel(logging.INFO)

# Initialize AWS clients
s3_client = boto3.client('s3')
dynamodb = boto3.resource('dynamodb')

# Environment variables
FLOW_RESULTS_TABLE = os.environ.get('FLOW_RESULTS_TABLE')
RESULTS_BUCKET = os.environ.get('RESULTS_BUCKET')


def classify_error(text: str) -> str:
    """Classify error type based on error message text."""
    if not text:
        return "unknown"
    if "Invalid API key" in text:
        return "invalid_api_key"
    if "RateLimitExceeded" in text:
        return "rate_limit"
    if "ActAgentError" in text:
        return "agent_error"
    if "StartFailed" in text or "Playwright" in text:
        return "browser_start_failed"
    if "TimeoutError" in text or "timed out" in text.lower():
        return "timeout"
    return "other"


def normalize_granularity(s: str) -> str:
    """Normalize granularity string to consistent format (gran_1, gran_2, etc.)."""
    return s.replace("gran_", "gran").replace("gran", "gran_").replace("gran__", "gran_")


def convert_floats_to_decimal(obj):
    """Convert float values to Decimal for DynamoDB compatibility."""
    if isinstance(obj, float):
        return Decimal(str(obj))
    elif isinstance(obj, dict):
        return {k: convert_floats_to_decimal(v) for k, v in obj.items()}
    elif isinstance(obj, list):
        return [convert_floats_to_decimal(i) for i in obj]
    return obj


def handler(event, context):
    """Main Lambda handler for S3 events."""
    logger.info(f"Received event: {json.dumps(event)}")
    
    table = dynamodb.Table(FLOW_RESULTS_TABLE)
    processed_count = 0
    
    for record in event.get('Records', []):
        try:
            # Extract S3 bucket and key from event
            bucket = record['s3']['bucket']['name']
            key = unquote_plus(record['s3']['object']['key'])
            
            logger.info(f"Processing s3://{bucket}/{key}")
            
            # Skip task_summary.json - we derive everything from individual flow results
            if key.endswith('task_summary.json'):
                logger.info(f"Skipping task_summary.json: {key}")
                continue
            
            # Only process results_summary.json and error.json
            filename = key.split('/')[-1]
            if filename not in ('results_summary.json', 'error.json'):
                logger.info(f"Skipping non-result file: {key}")
                continue
            
            # Parse S3 path: flows/{task_id}/{method}/{granularity}/filename.json
            parts = key.split('/')
            if len(parts) < 5:
                logger.warning(f"Unexpected path structure: {key}")
                continue
            
            task_id = parts[1]
            method = parts[2]
            granularity = normalize_granularity(parts[3])
            
            # Read JSON from S3
            response = s3_client.get_object(Bucket=bucket, Key=key)
            data = json.loads(response['Body'].read().decode('utf-8'))
            
            # Determine if this is a success or failure
            is_success = filename == 'results_summary.json'
            
            # Build DynamoDB item
            item = {
                'task_id': task_id,
                'flow_id': f"{method}#{granularity}",
                'task_name': data.get('task_name', ''),
                'method': method,
                'granularity': granularity,
                'starting_url': data.get('starting_url', ''),
                'status': 'success' if is_success else 'failed',
                'timestamp': data.get('timestamp', datetime.utcnow().isoformat()),
                's3_key': key,
            }
            
            if is_success:
                # Get the full results array with step-by-step details
                steps = data.get('results', [])
                
                # Aggregate metrics
                total_duration = sum(
                    s.get('metadata', {}).get('duration', 0) 
                    for s in steps
                )
                total_steps = sum(
                    s.get('metadata', {}).get('num_steps', 0) 
                    for s in steps
                )
                
                item['total_duration'] = convert_floats_to_decimal(total_duration)
                item['total_steps'] = total_steps
                item['num_instructions'] = len(steps)
                
                # Store full step-by-step results for detailed analysis
                # Convert any floats to Decimal for DynamoDB compatibility
                item['results'] = convert_floats_to_decimal(steps)
            else:
                # Parse error information
                error_text = data.get('error', '') or data.get('traceback', '')
                item['error_type'] = classify_error(error_text)
                item['error_text'] = error_text[:500]  # Truncate to 500 chars
            
            # Write to DynamoDB
            table.put_item(Item=item)
            processed_count += 1
            logger.info(f"Successfully indexed flow: {task_id}/{method}/{granularity} (status: {item['status']})")
            
        except Exception as e:
            logger.error(f"Error processing record: {str(e)}", exc_info=True)
            # Continue processing other records
            continue
    
    logger.info(f"Processed {processed_count} flow results")
    
    return {
        'statusCode': 200,
        'body': json.dumps({
            'message': f'Processed {processed_count} flow results',
            'processed': processed_count
        })
    }
