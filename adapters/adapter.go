package main

import (
	"encoding/json"
	"os"
	"regexp"
	"strconv"
	"strings"
)

func main() {
	var request struct {
		Version      int
		RuleRevision string
		Input        map[string]any
	}
	if json.NewDecoder(os.Stdin).Decode(&request) != nil {
		os.Exit(1)
	}
	reply := map[string]any{"version": request.Version, "ruleRevision": request.RuleRevision}
	raw, err := os.ReadFile("unit-price.txt")
	prices := strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
	quantity, ok := request.Input["quantity"].(float64)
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
