use std::{
    env, fs,
    io::{self, Read},
    process::ExitCode,
};

fn total(request: &json::JsonValue) -> Option<u32> {
    let quantity = request["input"]["quantity"].as_f64()?;
    if !(1.0..=1000.0).contains(&quantity) || quantity.fract() != 0.0 {
        return None;
    }
    let raw = fs::read_to_string("unit-price.txt").ok()?;
    let prices: Vec<_> = raw.strip_suffix('\n').unwrap_or(&raw).split('\n').collect();
    if prices.len() > 2 || prices.iter().any(|p|
        p.is_empty() || p.len() > 6 || p.starts_with('0') || !p.bytes().all(|b| b.is_ascii_digit())
    ) {
        return None;
    }
    let index = env::var("COUNTER_REPETITION").unwrap_or_default().parse::<usize>().unwrap_or(0);
    Some(quantity as u32 * prices[index % prices.len()].parse::<u32>().ok()?)
}

fn read_request() -> Option<json::JsonValue> {
    let mut raw = String::new();
    io::stdin().read_to_string(&mut raw).ok()?;
    let request = json::parse(&raw).ok()?;
    let revision = request["ruleRevision"].as_str()?;
    if request.len() != 3 || !request.has_key("input") || request["version"].as_f64()? != 2.0
        || revision.len() != 64
        || !revision.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    {
        return None;
    }
    Some(request)
}

fn main() -> ExitCode {
    let Some(request) = read_request() else {
        return ExitCode::FAILURE;
    };
    let mut reply = json::object! {
        version: 2,
        ruleRevision: request["ruleRevision"].clone(),
    };
    match total(&request) {
        Some(value) => reply["value"] = value.into(),
        None => reply["error"] = "invalid_output".into(),
    }
    println!("{}", reply.dump());
    ExitCode::SUCCESS
}
