use std::{env, fs, io::{self, Read}};

fn total(request: &json::JsonValue) -> Option<u32> {
    let quantity = request["input"]["quantity"].as_u32()?;
    let raw = fs::read_to_string("unit-price.txt").ok()?;
    let prices: Vec<_> = raw.strip_suffix('\n').unwrap_or(&raw).split('\n').collect();
    if !(1..=1000).contains(&quantity) || prices.len() > 2 || prices.iter().any(|p|
        p.is_empty() || p.len() > 6 || p.starts_with('0') || !p.bytes().all(|b| b.is_ascii_digit())
    ) {
        return None;
    }
    let index = env::var("COUNTER_REPETITION").unwrap_or_default().parse::<usize>().unwrap_or(0);
    Some(quantity * prices[index % prices.len()].parse::<u32>().ok()?)
}

fn main() {
    let mut raw = String::new();
    io::stdin().read_to_string(&mut raw).unwrap();
    let request = json::parse(&raw).unwrap();
    let mut reply = json::object! {
        version: request["version"].clone(),
        ruleRevision: request["ruleRevision"].clone(),
    };
    match total(&request) {
        Some(value) => reply["value"] = value.into(),
        None => reply["error"] = "invalid_output".into(),
    }
    println!("{}", reply.dump());
}
