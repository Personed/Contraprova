"""Adaptador de referência Counter v2. Executar com python3 -I -B."""
import json
import os
import re
import sys
from pathlib import Path


def reject_constant(_):
    # O decodificador padrão também reconhece NaN e infinitos fora do JSON.
    raise ValueError()


try:
    data = json.load(sys.stdin, parse_constant=reject_constant)
except (OSError, ValueError, RecursionError):
    sys.exit(1)

if (not isinstance(data, dict) or data.keys() != {"version", "ruleRevision", "input"}
        or data["version"] != 2 or not isinstance(data["ruleRevision"], str)
        or not re.fullmatch(r"[a-f0-9]{64}", data["ruleRevision"])):
    sys.exit(1)

reply = {"version": 2, "ruleRevision": data["ruleRevision"]}
try:
    quantity = data["input"]["quantity"]
    prices = Path("unit-price.txt").read_bytes().decode("ascii").removesuffix("\n").split("\n")
    if (type(quantity) not in (int, float) or not 1 <= quantity <= 1000
            or int(quantity) != quantity or len(prices) > 2
            or not all(re.fullmatch(r"[1-9][0-9]{0,5}", price) for price in prices)):
        raise ValueError()
    index = int(os.environ.get("COUNTER_REPETITION", 0)) % len(prices)
    reply["value"] = int(quantity) * int(prices[index])
except (KeyError, OSError, TypeError, ValueError):
    reply["error"] = "invalid_output"
print(json.dumps(reply))
