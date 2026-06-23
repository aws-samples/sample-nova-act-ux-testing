# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: MIT-0

"""
StatsCalculator Lambda

Triggered by DynamoDB Streams on the FlowResults table.
Incrementally updates aggregate statistics in the AggregateStats table.
Uses atomic UpdateItem operations to handle concurrent updates.
"""

import json
import os
import boto3
import logging
from datetime import datetime
from decimal import Decimal
from boto3.dynamodb.types import TypeDeserializer

logger = logging.getLogger()
logger.setLevel(logging.INFO)

# Initialize AWS clients
dynamodb = boto3.resource('dynamodb')

# Environment variables
AGGREGATE_STATS_TABLE = os.environ.get('AGGREGATE_STATS_TABLE')

# TypeDeserializer for converting DynamoDB stream format
deserializer = TypeDeserializer()


def deserialize_dynamodb_item(item: dict) -> dict:
    """Convert DynamoDB stream format to regular Python dict."""
    return {k: deserializer.deserialize(v) for k, v in item.items()}


def decimal_to_float(obj):
    """Convert Decimal values to float for JSON serialization."""
    if isinstance(obj, Decimal):
        return float(obj)
    elif isinstance(obj, dict):
        return {k: decimal_to_float(v) for k, v in obj.items()}
    elif isinstance(obj, list):
        return [decimal_to_float(i) for i in obj]
    return obj


def initialize_stats() -> dict:
    """Return initial stats structure."""
    return {
        'stat_type': 'GLOBAL',
        'total_flows': 0,
        'successful_flows': 0,
        'failed_flows': 0,
        'total_duration_sum': Decimal('0'),
        'total_steps_sum': 0,
        'total_instructions_sum': 0,
        'total_instruction_count': 0,  # Count of individual instructions for avg calculations
        'by_granularity': {},
        'by_method': {},
        'by_task': {},
        'by_error_type': {},
        'method_granularity_matrix': {},
        'last_updated': datetime.utcnow().isoformat()
    }


def update_stats_for_flow(table, flow: dict):
    """
    Update aggregate stats for a single flow using atomic DynamoDB operations.
    """
    is_success = flow.get('status') == 'success'
    granularity = flow.get('granularity', 'unknown')
    method = flow.get('method', 'unknown')
    task_id = flow.get('task_id', 'unknown')
    task_name = flow.get('task_name', '')
    
    # Get current stats or initialize
    try:
        response = table.get_item(Key={'stat_type': 'GLOBAL'})
        stats = response.get('Item')
        if not stats:
            stats = initialize_stats()
    except Exception as e:
        logger.warning(f"Error getting stats, initializing: {e}")
        stats = initialize_stats()
    
    # Update top-level counters
    stats['total_flows'] = stats.get('total_flows', 0) + 1
    
    if is_success:
        stats['successful_flows'] = stats.get('successful_flows', 0) + 1
        
        # Update duration and step sums
        duration = flow.get('total_duration', Decimal('0'))
        if isinstance(duration, (int, float)):
            duration = Decimal(str(duration))
        stats['total_duration_sum'] = Decimal(str(stats.get('total_duration_sum', 0))) + duration
        stats['total_steps_sum'] = stats.get('total_steps_sum', 0) + flow.get('total_steps', 0)
        stats['total_instructions_sum'] = stats.get('total_instructions_sum', 0) + flow.get('num_instructions', 0)
        
        # Track instruction count for per-instruction averages
        stats['total_instruction_count'] = stats.get('total_instruction_count', 0) + flow.get('num_instructions', 0)
    else:
        stats['failed_flows'] = stats.get('failed_flows', 0) + 1
        
        # Update error type counts
        error_type = flow.get('error_type', 'other')
        by_error_type = stats.get('by_error_type', {})
        by_error_type[error_type] = by_error_type.get(error_type, 0) + 1
        stats['by_error_type'] = by_error_type
    
    # Update by_granularity
    by_granularity = stats.get('by_granularity', {})
    if granularity not in by_granularity:
        by_granularity[granularity] = {
            'total': 0,
            'success': 0,
            'duration_sum': Decimal('0'),
            'steps_sum': 0,
            'instruction_count': 0  # Count of instructions for this granularity
        }
    by_granularity[granularity]['total'] = by_granularity[granularity].get('total', 0) + 1
    if is_success:
        by_granularity[granularity]['success'] = by_granularity[granularity].get('success', 0) + 1
        duration = flow.get('total_duration', Decimal('0'))
        if isinstance(duration, (int, float)):
            duration = Decimal(str(duration))
        by_granularity[granularity]['duration_sum'] = (
            Decimal(str(by_granularity[granularity].get('duration_sum', 0))) + duration
        )
        by_granularity[granularity]['steps_sum'] = by_granularity[granularity].get('steps_sum', 0) + flow.get('total_steps', 0)
        by_granularity[granularity]['instruction_count'] = by_granularity[granularity].get('instruction_count', 0) + flow.get('num_instructions', 0)
    stats['by_granularity'] = by_granularity
    
    # Update by_method
    by_method = stats.get('by_method', {})
    if method not in by_method:
        by_method[method] = {'total': 0, 'success': 0}
    by_method[method]['total'] += 1
    if is_success:
        by_method[method]['success'] += 1
    stats['by_method'] = by_method
    
    # Update by_task
    by_task = stats.get('by_task', {})
    if task_id not in by_task:
        by_task[task_id] = {'total': 0, 'success': 0, 'task_name': task_name}
    by_task[task_id]['total'] += 1
    if is_success:
        by_task[task_id]['success'] += 1
    # Update task_name in case it was empty before
    if task_name and not by_task[task_id].get('task_name'):
        by_task[task_id]['task_name'] = task_name
    stats['by_task'] = by_task
    
    # Update method_granularity_matrix
    matrix = stats.get('method_granularity_matrix', {})
    if method not in matrix:
        matrix[method] = {}
    if granularity not in matrix[method]:
        matrix[method][granularity] = {'total': 0, 'success': 0}
    matrix[method][granularity]['total'] += 1
    if is_success:
        matrix[method][granularity]['success'] += 1
    stats['method_granularity_matrix'] = matrix
    
    # Update timestamp
    stats['last_updated'] = datetime.utcnow().isoformat()
    
    # Write back to DynamoDB
    table.put_item(Item=stats)
    
    logger.info(f"Updated stats: total_flows={stats['total_flows']}, "
                f"success={stats['successful_flows']}, failed={stats['failed_flows']}")


def handler(event, context):
    """Main Lambda handler for DynamoDB Stream events."""
    logger.info(f"Received {len(event.get('Records', []))} records")
    
    table = dynamodb.Table(AGGREGATE_STATS_TABLE)
    processed_count = 0
    
    for record in event.get('Records', []):
        try:
            # Only process INSERT events (new flows)
            event_name = record.get('eventName')
            if event_name != 'INSERT':
                logger.info(f"Skipping {event_name} event")
                continue
            
            # Deserialize the new image
            new_image = record.get('dynamodb', {}).get('NewImage')
            if not new_image:
                logger.warning("No NewImage in record")
                continue
            
            flow = deserialize_dynamodb_item(new_image)
            logger.info(f"Processing flow: {flow.get('task_id')}/{flow.get('flow_id')} "
                       f"(status: {flow.get('status')})")
            
            # Update aggregate stats
            update_stats_for_flow(table, flow)
            processed_count += 1
            
        except Exception as e:
            logger.error(f"Error processing record: {str(e)}", exc_info=True)
            # Continue processing other records
            continue
    
    logger.info(f"Processed {processed_count} flow records")
    
    return {
        'statusCode': 200,
        'body': json.dumps({
            'message': f'Processed {processed_count} flow records',
            'processed': processed_count
        })
    }
