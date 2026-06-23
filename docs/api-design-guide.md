# Nova Act Analytics API Design Guide

This document describes the DynamoDB schema for flow test results and how to derive dashboard statistics from the stored data.

## Architecture Overview

```
S3 (flow results)
    │
    ▼ (S3 Event)
FlowIndexer Lambda
    │
    ▼ (writes)
┌─────────────────────┐
│   FlowResults       │  ← Raw flow-level data
│   (DynamoDB)        │
└─────────────────────┘
    │
    ▼ (DynamoDB Stream)
StatsCalculator Lambda
    │
    ▼ (writes)
┌─────────────────────┐
│   AggregateStats    │  ← Pre-computed statistics
│   (DynamoDB)        │
└─────────────────────┘
    │
    ▼ (reads)
ApiHandler Lambda → API Gateway → Dashboard
```

---

## Table 1: FlowResults (Raw Data)

Stores individual flow execution results. One item per flow (task + method + granularity combination).

### Schema

| Attribute | Type | Description |
|-----------|------|-------------|
| `task_id` | String (PK) | Unique identifier for the test task |
| `flow_id` | String (SK) | Format: `{method}#{granularity}` |
| `task_name` | String | Human-readable task name |
| `method` | String | Test method (e.g., "search_bar", "voice_search") |
| `granularity` | String | Granularity level (e.g., "high_level", "gran_1") |
| `starting_url` | String | URL where the test started |
| `status` | String | "success" or "failed" |
| `timestamp` | String | ISO 8601 timestamp |
| `s3_key` | String | S3 path to the source JSON file |

**Success-only attributes:**

| Attribute | Type | Description |
|-----------|------|-------------|
| `total_duration` | Number | Sum of all step durations (seconds) |
| `total_steps` | Number | Sum of browser steps across all instructions |
| `num_instructions` | Number | Count of instructions in the flow |
| `results` | List | Step-by-step execution details (see below) |

**Failure-only attributes:**

| Attribute | Type | Description |
|-----------|------|-------------|
| `error_type` | String | Classified error type |
| `error_text` | String | Error message (truncated to 500 chars) |

### Results Array Structure (for successful flows)

```json
{
  "results": [
    {
      "instruction": "Click on 'Explore Destinations'",
      "status": "completed",
      "metadata": {
        "num_steps": 2,
        "duration": 11.13
      }
    },
    {
      "instruction": "Find and click on 'Wolf 1061c'",
      "status": "completed", 
      "metadata": {
        "num_steps": 3,
        "duration": 17.78
      }
    }
  ]
}
```

### Error Types

| Error Type | Trigger Condition |
|------------|-------------------|
| `invalid_api_key` | "Invalid API key" in error text |
| `rate_limit` | "RateLimitExceeded" in error text |
| `agent_error` | "ActAgentError" in error text |
| `browser_start_failed` | "StartFailed" or "Playwright" in error text |
| `timeout` | "TimeoutError" or "timed out" in error text |
| `other` | Default for unclassified errors |

### Example Item

```json
{
  "task_id": "test-316261625",
  "flow_id": "explore_destinations#high_level",
  "task_name": "space_travel_test",
  "method": "explore_destinations",
  "granularity": "high_level",
  "starting_url": "https://nova.amazon.com/act/gym/next-dot/",
  "status": "success",
  "timestamp": "2026-03-16T20:27:14.123456",
  "s3_key": "flows/test-316261625/explore_destinations/high_level/results_summary.json",
  "total_duration": 44.47,
  "total_steps": 8,
  "num_instructions": 3,
  "results": [...]
}
```

---

## Table 2: AggregateStats (Pre-computed Statistics)

Stores incrementally-updated aggregate statistics. Currently uses a single "GLOBAL" record.

### Schema

| Attribute | Type | Description |
|-----------|------|-------------|
| `stat_type` | String (PK) | Always "GLOBAL" for now |
| `total_flows` | Number | Total flow executions |
| `successful_flows` | Number | Count of successful flows |
| `failed_flows` | Number | Count of failed flows |
| `total_duration_sum` | Number | Sum of all flow durations (seconds) |
| `total_steps_sum` | Number | Sum of all browser steps |
| `total_instructions_sum` | Number | Sum of instruction counts per flow |
| `total_instruction_count` | Number | Total individual instructions executed |
| `by_granularity` | Map | Stats grouped by granularity |
| `by_method` | Map | Stats grouped by method |
| `by_task` | Map | Stats grouped by task |
| `by_error_type` | Map | Error counts by type |
| `method_granularity_matrix` | Map | Success rates by method × granularity |
| `last_updated` | String | ISO 8601 timestamp of last update |

### Nested Structures

**by_granularity[granularity]:**
```json
{
  "total": 10,
  "success": 8,
  "duration_sum": 450.5,
  "steps_sum": 80,
  "instruction_count": 30
}
```

**by_method[method]:**
```json
{
  "total": 15,
  "success": 12
}
```

**by_task[task_id]:**
```json
{
  "total": 6,
  "success": 5,
  "task_name": "space_travel_test"
}
```

**by_error_type:**
```json
{
  "rate_limit": 5,
  "agent_error": 3,
  "timeout": 2
}
```

**method_granularity_matrix[method][granularity]:**
```json
{
  "total": 5,
  "success": 4
}
```

---

## Dashboard Statistics Derivation

### Executive Summary Metrics

| Metric | Formula | Source |
|--------|---------|--------|
| Pass Rate | `successful_flows / total_flows * 100` | AggregateStats |
| Error Rate | `failed_flows / total_flows * 100` | AggregateStats |
| Avg Step Duration | `total_duration_sum / total_instruction_count` | AggregateStats |
| Total Flows | `total_flows` | AggregateStats |
| Total Errors | `failed_flows` | AggregateStats |
| Unique Tasks | `len(by_task)` | AggregateStats |
| Unique Methods | `len(by_method)` | AggregateStats |

### Build Quality Score

```python
avg_duration = total_duration_sum / total_instruction_count
pass_rate = successful_flows / total_flows * 100
error_rate = failed_flows / total_flows * 100

build_quality = (
    pass_rate * 0.5 + 
    (100 - error_rate) * 0.3 + 
    min(100, 100 - avg_duration) * 0.2
)
```

### Success Rate by Granularity

```python
for gran, data in by_granularity.items():
    success_rate = data['success'] / data['total'] * 100
```

### Success Rate by Method

```python
for method, data in by_method.items():
    success_rate = data['success'] / data['total'] * 100
```

### Method × Granularity Matrix

```python
for method, grans in method_granularity_matrix.items():
    for gran, data in grans.items():
        success_rate = data['success'] / data['total'] * 100
```

### Error Distribution

```python
total_errors = sum(by_error_type.values())
for error_type, count in by_error_type.items():
    percentage = count / total_errors * 100
```

### Avg Steps per Instruction by Granularity

```python
for gran, data in by_granularity.items():
    avg_steps = data['steps_sum'] / data['instruction_count']
```

### Avg Duration by Granularity

```python
for gran, data in by_granularity.items():
    avg_duration = data['duration_sum'] / data['instruction_count']
```

---

## Step-Level Analysis (requires FlowResults query)

For detailed step-level views (waterfall charts, duration distributions), query FlowResults directly:

### Get Steps for a Specific Flow

```python
response = flow_results_table.get_item(
    Key={'task_id': task_id, 'flow_id': f'{method}#{granularity}'}
)
steps = response['Item']['results']
```

### Get All Steps for a Task

```python
response = flow_results_table.query(
    KeyConditionExpression=Key('task_id').eq(task_id)
)
for flow in response['Items']:
    for i, step in enumerate(flow.get('results', [])):
        # step['instruction'], step['metadata']['duration'], etc.
```

### Step-Level DataFrame Structure

For dashboard compatibility, transform to:

| Field | Source |
|-------|--------|
| flow_id | FlowResults.flow_id |
| task_id | FlowResults.task_id |
| task_name | FlowResults.task_name |
| method | FlowResults.method |
| granularity | FlowResults.granularity |
| step_index | enumerate(results) |
| instruction | results[i].instruction |
| num_steps | results[i].metadata.num_steps |
| duration | results[i].metadata.duration |

---

## Suggested API Endpoints

### GET /stats
Returns pre-computed aggregate statistics.

**Response:** AggregateStats GLOBAL record with computed rates.

### GET /flows
Returns list of all flows with summary info.

**Query params:** `?task_id=`, `?method=`, `?granularity=`, `?status=`

**Response:** List of FlowResults items (without full results array for performance).

### GET /flows/{task_id}/{flow_id}
Returns detailed flow including step-by-step results.

**Response:** Full FlowResults item with results array.

### GET /tasks
Returns task-level summary.

**Response:** Derived from `by_task` in AggregateStats.

### GET /errors
Returns error details for failed flows.

**Query params:** `?error_type=`

**Response:** FlowResults items where status=failed.

---

---

## Known Gaps / Future Enhancements

The following dashboard features require querying FlowResults directly (cannot be derived from AggregateStats alone):

### 1. Per-Task Duration Stats
Dashboard shows `avg_step_duration` per task. Current `by_task` only tracks success counts.

**Workaround:** Query FlowResults filtered by task_id, aggregate durations.

**Future:** Add `duration_sum` and `instruction_count` to `by_task` entries.

### 2. Errors by Granularity
Dashboard shows error distribution broken down by granularity AND error type.

**Workaround:** Query FlowResults where status=failed, group by granularity and error_type.

**Future:** Add `by_granularity_error_type` nested map.

### 3. Per-Task-Per-Granularity Stats (Funnel Analysis)
Dashboard funnel shows success rate for each granularity within a specific task.

**Workaround:** Query FlowResults filtered by task_id, group by granularity.

**Future:** Add `by_task_granularity` nested map or use composite key.

### 4. Median Calculations
Dashboard shows median duration. Aggregates only store sums (can compute mean, not median).

**Workaround:** Query FlowResults.results array, compute median client-side.

**Note:** Median requires access to individual values; cannot be incrementally computed.

---

## Infra vs Agent Error Classification

For "adjusted" success rates that exclude infrastructure errors:

**Infra errors (exclude from adjusted rate):**
- `rate_limit`
- `invalid_api_key`
- `browser_start_failed`

**Agent errors (include in adjusted rate):**
- `agent_error`
- `timeout`
- `other`

```python
infra_errors = by_error_type.get('rate_limit', 0) + 
               by_error_type.get('invalid_api_key', 0) + 
               by_error_type.get('browser_start_failed', 0)

adjusted_total = total_flows - infra_errors
adjusted_success_rate = successful_flows / adjusted_total * 100
```
