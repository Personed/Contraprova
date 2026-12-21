"""Adaptador de referência Counter v2. Executar com python3 -I -B."""
import json
import os
import re
import sys
from pathlib import Path

data = json.load(sys.stdin)
reply = {"version": data["version"], "ruleRevision": data["ruleRevision"]}
try:
    quantity = data["input"]["quantity"]
    prices = Path("unit-price.txt").read_bytes().decode("ascii").removesuffix("\n").split("\n")
    if (type(quantity) is not int or not 1 <= quantity <= 1000 or len(prices) > 2
            or not all(re.fullmatch(r"[1-9][0-9]{0,5}", price) for price in prices)):
        raise ValueError()
    index = int(os.environ.get("COUNTER_REPETITION", 0)) % len(prices)
    reply["value"] = quantity * int(prices[index])
except (KeyError, OSError, TypeError, ValueError):
    reply["error"] = "invalid_output"
print(json.dumps(reply))
