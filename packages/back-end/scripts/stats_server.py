from dataclasses import is_dataclass
import json
import time
import sys
import traceback
from gbstats.gbstats import process_multiple_experiment_results


def encode_result(value):
    if is_dataclass(value):
        return vars(value)
    raise TypeError(f"Object of type {type(value).__name__} is not JSON serializable")


for line in sys.stdin:
    start = time.time()

    # Read from stdin and parse JSON
    try:
        input = json.loads(line, strict=False)
    except json.JSONDecodeError as e:
        sys.stderr.write(f"Invalid JSON input: {str(e)}\n")
        sys.stderr.flush()
        continue
    except Exception as e:
        sys.stderr.write(f"Unexpected error parsing input: {str(e)}\n")
        sys.stderr.flush()
        continue

    # Extract required fields
    try:
        id = input["id"]
        data = input["data"]
    except KeyError as e:
        sys.stderr.write(f"Missing required field: {str(e)}\n")
        sys.stderr.flush()
        continue
    except TypeError as e:
        sys.stderr.write(f"Input is not a valid object: {str(e)}\n")
        sys.stderr.flush()
        continue
    except Exception as e:
        sys.stderr.write(f"Error extracting fields from input: {str(e)}\n")
        sys.stderr.flush()
        continue

    # Process experiment results
    try:
        results = process_multiple_experiment_results(data)
        sys.stdout.write(
            json.dumps(
                {"id": id, "results": results, "time": time.time() - start},
                default=encode_result,
                separators=(",", ":"),
                allow_nan=True,
            )
            + "\n"
        )
        sys.stdout.flush()
    except Exception as e:
        sys.stdout.write(json.dumps({
            'id': id,
            'error': str(e),
            # Include formatted stack trace
            'stack_trace': traceback.format_exc(),
            'time': time.time() - start
        }, allow_nan=True) + "\n")
        sys.stdout.flush()
