"""Print a build's duration and environment from the CI status JSON.

The CI API returns started_at in epoch milliseconds.
"""

import json
import os
import sys
import time

status = json.load(open(sys.argv[1]))
minutes = (time.time() - status.get("started_at", 0)) / 60
environment = os.environ.get("CI_ENVIRONMENT") or "production"
print(f"{minutes:.0f} min on {environment}")
