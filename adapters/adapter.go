package main

import (
	"encoding/json"
	"io"
	"os"
	"regexp"
	"strconv"
	"strings"
)

func main() {
	// Um único documento e nomes de campos exatos, inclusive a caixa.
	var request map[string]any
	data, err := io.ReadAll(os.Stdin)
	if err != nil || json.Unmarshal(data, &request) != nil {
		os.Exit(1)
	}
	revision, _ := request["ruleRevision"].(string)
	rawInput, present := request["input"]
	if len(request) != 3 || !present || request["version"] != float64(2) ||
		!regexp.MustCompile("^[a-f0-9]{64}$").MatchString(revision) {
		os.Exit(1)
	}
	input, _ := rawInput.(map[string]any)
	reply := map[string]any{"version": 2, "ruleRevision": revision}
	raw, err := os.ReadFile("unit-price.txt")
	prices := strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
	quantity, ok := input["quantity"].(float64)
	valid := err == nil && ok && quantity >= 1 && quantity <= 1000 && quantity == float64(int(quantity)) && len(prices) <= 2
	pattern := regexp.MustCompile("^[1-9][0-9]{0,5}$")
	for _, price := range prices {
		valid = valid && pattern.MatchString(price)
	}
	if valid {
		index, _ := strconv.Atoi(os.Getenv("COUNTER_REPETITION"))
		price, _ := strconv.Atoi(prices[index%len(prices)])
		reply["value"] = int(quantity) * price
	} else {
		reply["error"] = "invalid_output"
	}
	json.NewEncoder(os.Stdout).Encode(reply)
}
