# Copyright Amazon.com, Inc. or its affiliates. All Rights Reserved.
# SPDX-License-Identifier: MIT-0

#!/usr/bin/env python3
"""Upload tasks from tasks.json to the TaskTable DynamoDB table."""

import json
import boto3
import argparse
from datetime import datetime, timezone

TABLE_NAME = "TaskTable"

def upload_tasks(limit: int):
    dynamodb = boto3.resource("dynamodb")
    table = dynamodb.Table(TABLE_NAME)

    with open("tasks.json") as f:
        data = json.load(f)

    tasks = data["tasks"][:limit]
    timestamp = datetime.now(timezone.utc).isoformat()

    for i, task in enumerate(tasks):
        task_id = f"task-{int(datetime.now(timezone.utc).timestamp())}-{i:03d}"

        methods = []
        for method in task["methods"]:
            methods.append({
                "method_name": method["method_name"],
                "granularities": [
                    {
                        "granularity_name": "high_level",
                        "steps": [method["description"]]
                    }
                ]
            })

        item = {
            "task_id": task_id,
            "task_name": task["task_name"],
            "starting_url": task["starting_url"],
            "methods": methods,
            "timestamp": timestamp,
        }

        table.put_item(Item=item)
        print(f"[{i+1}/{len(tasks)}] Uploaded {task['task_name']} as {task_id}")

    print(f"\nDone. Uploaded {len(tasks)} tasks to {TABLE_NAME}.")

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--limit", type=int, default=10, help="Max tasks to upload (default: 10)")
    args = parser.parse_args()
    upload_tasks(args.limit)
