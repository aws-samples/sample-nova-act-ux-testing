#!/usr/bin/env python3
# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: MIT-0

import os
import json
import time
import uuid
import logging
import boto3
from datetime import datetime
from concurrent.futures import ThreadPoolExecutor, as_completed
from nova_act import NovaAct, Workflow

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger("nova-act-processor")

# Initialize boto3 client for Nova Act workflow creation
nova_act_client = boto3.client('nova-act')

def create_workflow_if_needed(workflow_name, aws_region):
    """
    Create workflow definition if it doesn't exist.
    EXACTLY like test_locally.py does it.
    """
    try:
        # Try to create the workflow definition
        response = nova_act_client.create_workflow_definition(
            name=workflow_name,
            description=f"Workflow for {workflow_name}",
            clientToken=str(uuid.uuid4())
        )
        logger.info(f"✓ Created workflow definition: {workflow_name}")
        return True
    except nova_act_client.exceptions.ConflictException:
        # Workflow already exists, that's fine
        logger.info(f"✓ Workflow definition already exists: {workflow_name}")
        return True
    except Exception as e:
        # Log warning but continue - test_locally.py does this
        logger.warning(f"⚠ Warning: Could not create workflow definition: {e}")
        logger.warning(f"  Continuing with workflow name: {workflow_name}")
        return True  # Return True to continue anyway

def process_flow_inner(flow_data, results_bucket, batch_id, logs_directory):
    """
    Inner function that processes a flow using Nova Act with Workflow context manager
    """
    flow_id = flow_data.get('flow_id')
    task_id = flow_data.get('task_id')
    method_name = flow_data.get('method_name')
    granularity_name = flow_data.get('granularity_name')
    instructions = flow_data.get('instructions', [])
    starting_url = flow_data.get('starting_url', 'https://nova.amazon.com/act/gym/next-dot/')
    task_name = flow_data.get('task_name', '')
    
    # Get workflow name from flow data or use default (max 40 chars)
    workflow_name = flow_data.get('workflow_definition_name', 'ux-flow-processor')[:40]
    
    # Get AWS region from environment or default to us-east-1
    aws_region = os.environ.get('AWS_REGION', 'us-east-1')
    
    logger.info(f"Using workflow definition: {workflow_name}")
    
    # Create workflow definition if it doesn't exist - EXACTLY like test_locally.py
    create_workflow_if_needed(workflow_name, aws_region)
    
    try:
        # Use Workflow context manager for dynamic workflow execution
        with Workflow(
            workflow_definition_name=workflow_name,
            model_id="nova-act-latest",
            boto_session_kwargs={
                "region_name": aws_region
            }
        ) as workflow:
            with NovaAct(
                starting_page=starting_url,
                logs_directory=logs_directory,
                record_video=True,
                headless=True,  # Run in headless mode for ECS container
                workflow=workflow  # Pass workflow to NovaAct
            ) as nova:
                # Process each instruction in the flow
                results = []
                for i, instruction in enumerate(instructions):
                    logger.info(f"Executing instruction {i+1}/{len(instructions)}: {instruction[:50]}...")
                    
                    # Execute the instruction
                    result = nova.act(instruction)
                    
                    # Store the result - act() returns ActResult with different attributes than act_get()
                    results.append({
                        "instruction": instruction,
                        "status": "completed",
                        "metadata": {
                            "num_steps": result.metadata.num_steps_executed if hasattr(result, 'metadata') else 0,
                            "duration": (result.metadata.end_time - result.metadata.start_time) if hasattr(result, 'metadata') else 0
                        }
                    })
                    
                    time.sleep(1)  # nosemgrep: arbitrary-sleep
        
        # Write summary results to a JSON file
        summary_path = f"{logs_directory}/results_summary.json"
        with open(summary_path, 'w') as f:
            json.dump({
                "flow_id": flow_id,
                "task_id": task_id,
                "task_name": task_name,
                "method_name": method_name,
                "granularity_name": granularity_name,
                "batch_id": batch_id,
                "timestamp": datetime.utcnow().isoformat(),
                "starting_url": starting_url,
                "results": results
            }, f, indent=2)
        
        # Upload to S3
        # Path structure: flows/{task_id}/{method_name}/{granularity_name}/
        s3_path_prefix = f"flows/{task_id}/{method_name}/{granularity_name}"
        s3_client = boto3.client('s3')
        s3_client.upload_file(
            summary_path,
            results_bucket,
            f"{s3_path_prefix}/results_summary.json"
        )

        # Upload log files and screenshots to S3
        if os.path.exists(logs_directory):
            for root, dirs, files in os.walk(logs_directory):
                for file in files:
                    if file.endswith('.png') or file.endswith('.html') or file.endswith('.webm') or file.endswith('.json'):
                        src_path = os.path.join(root, file)
                        rel_path = os.path.relpath(src_path, logs_directory)
                        s3_client.upload_file(
                            src_path,
                            results_bucket,
                            f"{s3_path_prefix}/{rel_path}"
                        )
        
        logger.info(f"Successfully processed flow {flow_id}")
        return True
    
    except Exception as e:
        logger.error(f"Error processing flow {flow_id}: {str(e)}")
        import traceback
        traceback.print_exc()
        
        # Write error information
        error_data = json.dumps({
            "flow_id": flow_id,
            "task_id": task_id,
            "task_name": task_name,
            "method_name": method_name,
            "granularity_name": granularity_name,
            "batch_id": batch_id,
            "timestamp": datetime.utcnow().isoformat(),
            "error": str(e),
            "traceback": traceback.format_exc()
        })
        
        # Write error to S3
        s3_path_prefix = f"flows/{task_id}/{method_name}/{granularity_name}"
        try:
            s3_client = boto3.client('s3')
            s3_client.put_object(
                Body=error_data,
                Bucket=results_bucket,
                Key=f"{s3_path_prefix}/error.json"
            )

            # Upload log files and screenshots even on failure
            if os.path.exists(logs_directory):
                for root, dirs, files in os.walk(logs_directory):
                    for file in files:
                        if file.endswith('.png') or file.endswith('.html') or file.endswith('.webm') or file.endswith('.json'):
                            src_path = os.path.join(root, file)
                            rel_path = os.path.relpath(src_path, logs_directory)
                            s3_client.upload_file(
                                src_path,
                                results_bucket,
                                f"{s3_path_prefix}/{rel_path}"
                            )
        except Exception as s3_error:
            logger.error(f"Failed to write error to S3: {str(s3_error)}")
        
        return False


def process_flow(flow_data, results_bucket, batch_id):
    """
    Process a single flow using Nova Act and store results in S3
    """
    flow_id = flow_data.get('flow_id')
    task_id = flow_data.get('task_id')
    method_name = flow_data.get('method_name')
    granularity_name = flow_data.get('granularity_name')
    
    if not flow_id or not task_id or not method_name or not granularity_name:
        logger.error(f"Flow data missing required fields: flow_id={flow_id}, task_id={task_id}, method_name={method_name}, granularity_name={granularity_name}")
        return False
    
    # Extract flow instructions and starting URL
    instructions = flow_data.get('instructions', [])
    starting_url = flow_data.get('starting_url', 'https://nova.amazon.com/act/gym/next-dot/')
    task_name = flow_data.get('task_name', '')
    
    logger.info(f"Processing flow {flow_id} ({task_name}) - {method_name}/{granularity_name} with {len(instructions)} instructions")
    
    # Create unique log directory for this flow
    flow_run_id = str(uuid.uuid4())
    logs_directory = f"nova_act_logs_{flow_run_id}"
    os.makedirs(logs_directory, exist_ok=True)
    
    return process_flow_inner(flow_data, results_bucket, batch_id, logs_directory)

def generate_task_summaries(flow_results, results_bucket):
    """
    Generate task-level summary files for each unique task
    """
    # Group results by task_id
    task_groups = {}
    for flow_data, success in flow_results:
        task_id = flow_data.get('task_id')
        if task_id:
            if task_id not in task_groups:
                task_groups[task_id] = {
                    'task_data': flow_data,
                    'results': []
                }
            task_groups[task_id]['results'].append((flow_data, success))
    
    # Generate summary for each task
    for task_id, task_info in task_groups.items():
        task_data = task_info['task_data']
        results = task_info['results']
        
        # Count successes and failures by method
        method_results = {}
        total_success = 0
        total_failed = 0
        
        for flow_data, success in results:
            method_name = flow_data.get('method_name', 'unknown')
            granularity_name = flow_data.get('granularity_name', 'unknown')
            
            if method_name not in method_results:
                method_results[method_name] = {}
            
            method_results[method_name][granularity_name] = "success" if success else "failed"
            
            if success:
                total_success += 1
            else:
                total_failed += 1
        
        # Create task summary
        task_summary = {
            "task_id": task_id,
            "task_name": task_data.get('task_name', ''),
            "starting_url": task_data.get('starting_url', ''),
            "timestamp": datetime.utcnow().isoformat(),
            "total_flows": len(results),
            "successful_flows": total_success,
            "failed_flows": total_failed,
            "method_results": method_results
        }
        
        # Save task summary to S3
        try:
            s3_client = boto3.client('s3')
            s3_client.put_object(
                Body=json.dumps(task_summary, indent=2),
                Bucket=results_bucket,
                Key=f"flows/{task_id}/task_summary.json"
            )
            logger.info(f"Saved task summary to S3 for task {task_id}")
        except Exception as e:
            logger.error(f"Failed to write task summary to S3 for task {task_id}: {str(e)}")

def main():
    """
    Main function to process all flows in the batch
    """
    # Get environment variables
    flow_data_json = os.environ.get('FLOW_DATA')
    batch_id = os.environ.get('BATCH_ID')
    results_bucket = os.environ.get('RESULTS_BUCKET')
    
    if not flow_data_json:
        logger.error("FLOW_DATA environment variable not set")
        return 1
    
    if not batch_id:
        logger.error("BATCH_ID environment variable not set")
        return 1
    
    if not results_bucket:
        logger.error("RESULTS_BUCKET environment variable not set")
        return 1
    
    try:
        # Parse flow data
        flow_data_list = json.loads(flow_data_json)
        logger.info(f"Processing batch {batch_id} with {len(flow_data_list)} flows")
        
        # Process flows in parallel and collect results
        success_count = 0
        flow_results = []  # Store (flow_data, success) tuples for task summaries
        max_workers = min(len(flow_data_list), 10)  # Limit concurrent sessions
        
        with ThreadPoolExecutor(max_workers=max_workers) as executor:
            future_to_flow = {
                executor.submit(process_flow, flow_data, results_bucket, batch_id): flow_data
                for flow_data in flow_data_list
            }
            
            for future in as_completed(future_to_flow.keys()):
                flow_data = future_to_flow[future]
                try:
                    success = future.result()
                    flow_results.append((flow_data, success))
                    if success:
                        success_count += 1
                except Exception as e:
                    flow_id = flow_data.get('flow_id', 'unknown')
                    logger.error(f"Unhandled error in flow {flow_id}: {str(e)}")
                    flow_results.append((flow_data, False))
                    # Continue processing other flows
        
        # Generate task-level summaries
        generate_task_summaries(flow_results, results_bucket)
        
        # Write batch summary to S3
        batch_summary = json.dumps({
            "batch_id": batch_id,
            "timestamp": datetime.utcnow().isoformat(),
            "total_flows": len(flow_data_list),
            "successful_flows": success_count,
            "failed_flows": len(flow_data_list) - success_count,
            "unique_tasks": len(set(flow_data.get('task_id') for flow_data, _ in flow_results))
        })
        s3_client = boto3.client('s3')
        s3_client.put_object(
            Body=batch_summary,
            Bucket=results_bucket,
            Key=f"batch_logs/batch_summary_{batch_id}.json"
        )
        
        logger.info(f"Batch {batch_id} processing complete: {success_count}/{len(flow_data_list)} flows successful")
        return 0
        
    except Exception as e:
        logger.error(f"Error processing batch: {str(e)}")
        return 1

if __name__ == "__main__":
    exit(main())
